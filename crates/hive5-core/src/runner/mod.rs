pub mod client;
pub mod outbox;
pub mod pairing;
pub mod sandbox;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::paths::Paths;
use crate::store;
use crate::types::{CoreRunnerInfo, RunnerState};
use crate::util::now_iso;

pub const RUNNER_PROTOCOL: u32 = 2;
pub const DEFAULT_MAX_RUNS: u32 = 2;
pub const MAX_RUNS_LIMIT: u32 = 64;
const STOP_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

pub fn clamp_max_runs(n: u64) -> u32 {
    u32::try_from(n).unwrap_or(MAX_RUNS_LIMIT).clamp(1, MAX_RUNS_LIMIT)
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunnerConfig {
    pub server: Option<String>,
    pub device_id: Option<String>,
    pub name: Option<String>,
    pub projects: BTreeMap<String, String>,
    pub repos: BTreeMap<String, String>,
    pub remotes: BTreeMap<String, String>,
    pub max_concurrent_runs: Option<u32>,
    pub clone_root: Option<String>,
    pub enabled: bool,
    pub herdr: crate::herdr::HerdrSettings,
    pub orca: crate::workspace::IntegrationSettings,
    pub rex: crate::workspace::IntegrationSettings,
}

impl RunnerConfig {
    pub fn load(paths: &Paths) -> Self {
        store::read_json(&paths.runner_json()).ok().flatten().unwrap_or_default()
    }

    pub fn save(&self, paths: &Paths) -> std::io::Result<()> {
        store::write_json_atomic(&paths.runner_json(), self, 0o600)
    }

    pub fn max_runs(&self) -> u32 {
        self.max_concurrent_runs.unwrap_or(DEFAULT_MAX_RUNS).clamp(1, MAX_RUNS_LIMIT)
    }
}

pub fn read_token(paths: &Paths) -> Option<String> {
    std::fs::read_to_string(paths.runner_token()).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn write_token(paths: &Paths, token: &str) -> std::io::Result<()> {
    store::write_private(&paths.runner_token(), format!("{token}\n").as_bytes())
}

pub fn ws_url(server: &str) -> RpcResult<String> {
    let s = server.trim().trim_end_matches('/');
    let rest = if let Some(r) = s.strip_prefix("https://") {
        format!("wss://{r}")
    } else if let Some(r) = s.strip_prefix("http://") {
        format!("ws://{r}")
    } else if s.starts_with("wss://") || s.starts_with("ws://") {
        s.to_string()
    } else {
        return Err(RpcError::invalid_params("server must be an http(s):// address"));
    };
    if rest.ends_with("/ws/runner") {
        Ok(rest)
    } else {
        Ok(format!("{rest}/ws/runner"))
    }
}

pub struct RunnerShared {
    pub info: Mutex<CoreRunnerInfo>,
    pub report_providers: tokio::sync::Notify,
}

impl RunnerShared {
    pub fn set_state(&self, state: RunnerState, error: Option<String>) {
        let mut i = self.info.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        i.state = state;
        if state == RunnerState::Online {
            i.connected_at = Some(now_iso());
            i.last_error = None;
        } else {
            i.connected_at = None;
        }
        if error.is_some() {
            i.last_error = error;
        }
    }

    pub fn set_active(&self, n: u32) {
        self.info.lock().unwrap_or_else(std::sync::PoisonError::into_inner).active_runs = n;
    }

    pub fn set_max_runs(&self, n: u32) {
        self.info.lock().unwrap_or_else(std::sync::PoisonError::into_inner).max_concurrent_runs = n;
    }

    pub fn set_device(&self, id: &str) {
        self.info.lock().unwrap_or_else(std::sync::PoisonError::into_inner).device_id = Some(id.to_string());
    }
}

pub struct RunnerHandle {
    shared: Arc<RunnerShared>,
    stop: watch::Sender<bool>,
    stopped: StoppedRunner,
}

pub struct StoppedRunner {
    task: tokio::task::JoinHandle<()>,
    saver: tokio::task::JoinHandle<()>,
    previous: tokio::task::JoinHandle<()>,
}

impl RunnerHandle {
    pub fn info(&self) -> CoreRunnerInfo {
        self.shared.info.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    pub fn stop(self) -> StoppedRunner {
        let _ = self.stop.send(true);
        self.stopped
    }

    pub fn report_providers(&self) {
        self.shared.report_providers.notify_one();
    }

    pub fn info_from_disk(paths: &Paths) -> CoreRunnerInfo {
        let cfg = RunnerConfig::load(paths);
        let max_concurrent_runs = cfg.max_runs();
        CoreRunnerInfo {
            server: cfg.server,
            device_id: cfg.device_id,
            projects: cfg.projects,
            repos: cfg.repos,
            max_concurrent_runs,
            ..CoreRunnerInfo::disabled()
        }
    }
}

fn project_roots(cfg: &RunnerConfig) -> Vec<PathBuf> {
    cfg.projects.values().chain(cfg.repos.values()).map(PathBuf::from).collect()
}

fn stop_runner(d: &Daemon) -> Option<StoppedRunner> {
    let old = d.runner.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
    old.map(RunnerHandle::stop)
}

fn park_stopping(d: &Daemon) {
    if let Some(stopped) = stop_runner(d) {
        d.runner_stopping.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push(stopped);
    }
}

fn take_parked(d: &Daemon) -> Vec<StoppedRunner> {
    std::mem::take(&mut *d.runner_stopping.lock().unwrap_or_else(std::sync::PoisonError::into_inner))
}

pub async fn wait_stopped(stopped: StoppedRunner) {
    let StoppedRunner { mut task, saver, previous } = stopped;
    if tokio::time::timeout(STOP_WAIT, &mut task).await.is_err() {
        tracing::warn!("the previous runner did not stop in time");
        task.abort();
        let _ = task.await;
    }
    for (what, handle) in [("writer", saver), ("previous runner", previous)] {
        if let Err(e) = handle.await {
            tracing::warn!(error = %e, "runner {what} failed");
        }
    }
}

pub async fn wait_all_stopped(d: &Daemon) {
    let current = stop_runner(d);
    for stopped in current.into_iter().chain(take_parked(d)) {
        wait_stopped(stopped).await;
    }
}

pub fn start(d: &Arc<Daemon>) -> RpcResult<CoreRunnerInfo> {
    let cfg = RunnerConfig::load(&d.paths);
    d.set_extra_roots(project_roots(&cfg));
    let token = read_token(&d.paths).ok_or_else(|| RpcError::invalid_state(ErrorReason::RunnerNotConfigured, "No device token: pair the device"))?;
    let server = cfg.server.clone().ok_or_else(|| RpcError::invalid_state(ErrorReason::RunnerNotConfigured, "No Hive5 server address"))?;
    let url = ws_url(&server)?;
    let info = CoreRunnerInfo {
        state: RunnerState::Connecting,
        server: Some(server.clone()),
        device_id: cfg.device_id.clone(),
        projects: cfg.projects.clone(),
        repos: cfg.repos.clone(),
        max_concurrent_runs: cfg.max_runs(),
        ..CoreRunnerInfo::disabled()
    };
    let shared = Arc::new(RunnerShared { info: Mutex::new(info.clone()), report_providers: tokio::sync::Notify::new() });
    let (stop_tx, stop_rx) = watch::channel(false);
    let (saver_tx, saver) = client::spawn_runs_saver(d.paths.runner_dir().join("runs.json"));
    let mut slot = d.runner.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let older: Vec<StoppedRunner> = slot.take().map(RunnerHandle::stop).into_iter().chain(take_parked(d)).collect();
    let (stopped_tx, stopped_rx) = tokio::sync::oneshot::channel::<()>();
    let previous = tokio::spawn(async move {
        for stopped in older {
            wait_stopped(stopped).await;
        }
        drop(stopped_tx);
    });
    let (d2, shared2) = (d.clone(), shared.clone());
    let task = tokio::spawn(async move {
        let _ = stopped_rx.await;
        client::run(d2, shared2, stop_rx, client::Connection { url, server, token }, saver_tx).await;
    });
    *slot = Some(RunnerHandle { shared, stop: stop_tx, stopped: StoppedRunner { task, saver, previous } });
    drop(slot);
    Ok(info)
}

pub fn start_if_enabled(d: &Arc<Daemon>) {
    let cfg = RunnerConfig::load(&d.paths);
    d.set_extra_roots(project_roots(&cfg));
    if d.runner_enabled && cfg.enabled {
        if let Err(e) = start(d) {
            tracing::warn!(error = %e, "runner not started");
        }
    }
}

#[derive(Clone, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConfigureParams {
    pub server: String,
    pub device_token: String,
    pub projects: Option<BTreeMap<String, Option<String>>>,
    /// PLQ-455: repository id → path (null removes), merged like `projects`
    pub repos: Option<BTreeMap<String, Option<String>>>,
    pub enable: Option<bool>,
    pub max_concurrent_runs: Option<u32>,
    pub device_id: Option<String>,
    pub name: Option<String>,
}

impl std::fmt::Debug for ConfigureParams {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConfigureParams")
            .field("server", &self.server)
            .field("device_token", &"<redacted>")
            .field("projects", &self.projects)
            .field("repos", &self.repos)
            .field("enable", &self.enable)
            .field("max_concurrent_runs", &self.max_concurrent_runs)
            .field("device_id", &self.device_id)
            .field("name", &self.name)
            .finish()
    }
}

impl RunnerConfig {
    pub fn record_remote(&mut self, path: &str) {
        match crate::review_git::push_url_of(std::path::Path::new(path)) {
            Some(url) => self.remotes.insert(path.to_string(), url),
            None => self.remotes.remove(path),
        };
    }

    pub fn known_remote(&self, repo: &std::path::Path) -> Option<&str> {
        self.remotes.get(repo.to_string_lossy().as_ref()).map(String::as_str)
    }

    fn forget_unmapped_remotes(&mut self) {
        let mapped: std::collections::BTreeSet<&String> = self.projects.values().chain(self.repos.values()).collect();
        self.remotes.retain(|path, _| mapped.contains(path));
    }
}

fn merge_paths(map: &mut BTreeMap<String, String>, patch: BTreeMap<String, Option<String>>, what: &str) -> RpcResult<Vec<String>> {
    let mut set = Vec::new();
    for (id, path) in patch {
        if id.trim().is_empty() || id.len() > 100 {
            return Err(RpcError::invalid_params(format!("Invalid {what} id")));
        }
        match path {
            Some(path) => {
                let pb = PathBuf::from(&path);
                if !pb.is_absolute() || !pb.is_dir() {
                    return Err(RpcError::invalid_params(format!("The {what} path does not exist: {path}")));
                }
                let canon = std::fs::canonicalize(&pb).unwrap_or(pb).to_string_lossy().into_owned();
                set.push(canon.clone());
                map.insert(id, canon);
            }
            None => {
                map.remove(&id);
            }
        }
    }
    Ok(set)
}

pub fn configure(d: &Arc<Daemon>, p: ConfigureParams) -> RpcResult<CoreRunnerInfo> {
    ws_url(&p.server)?;
    if p.device_token.trim().is_empty() || p.device_token.len() > 200 {
        return Err(RpcError::invalid_params("Invalid device token"));
    }
    let mut cfg = RunnerConfig::load(&d.paths);
    cfg.server = Some(p.server.trim().trim_end_matches('/').to_string());
    let mut set = merge_paths(&mut cfg.projects, p.projects.unwrap_or_default(), "project")?;
    set.extend(merge_paths(&mut cfg.repos, p.repos.unwrap_or_default(), "repository")?);
    for path in &set {
        cfg.record_remote(path);
    }
    cfg.forget_unmapped_remotes();
    if let Some(n) = p.max_concurrent_runs {
        cfg.max_concurrent_runs = Some(clamp_max_runs(u64::from(n)));
    }
    if p.device_id.is_some() {
        cfg.device_id = p.device_id;
    }
    if p.name.is_some() {
        cfg.name = p.name;
    }
    let enable = p.enable.unwrap_or(true);
    cfg.enabled = enable;
    cfg.save(&d.paths).map_err(|e| RpcError::internal(e.to_string()))?;
    write_token(&d.paths, p.device_token.trim()).map_err(|e| RpcError::internal(e.to_string()))?;
    d.set_extra_roots(project_roots(&cfg));
    if enable {
        start(d)
    } else {
        park_stopping(d);
        Ok(d.runner_info())
    }
}

pub fn disable(d: &Arc<Daemon>, forget: bool) -> RpcResult<CoreRunnerInfo> {
    park_stopping(d);
    let mut cfg = RunnerConfig::load(&d.paths);
    cfg.enabled = false;
    if forget {
        cfg = RunnerConfig::default();
        let _ = std::fs::remove_file(d.paths.runner_token());
    }
    cfg.save(&d.paths).map_err(|e| RpcError::internal(e.to_string()))?;
    d.set_extra_roots(project_roots(&cfg));
    Ok(RunnerHandle::info_from_disk(&d.paths))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ws_urls() {
        assert_eq!(ws_url("https://hive.example:10000/").unwrap(), "wss://hive.example:10000/ws/runner");
        assert_eq!(ws_url("http://127.0.0.1:3560").unwrap(), "ws://127.0.0.1:3560/ws/runner");
        assert_eq!(ws_url("ws://x/ws/runner").unwrap(), "ws://x/ws/runner");
        assert!(ws_url("ftp://x").is_err());
    }

    #[test]
    fn config_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths { state: dir.path().to_path_buf(), socket: dir.path().join("s.sock") };
        let mut c = RunnerConfig { server: Some("https://h".into()), enabled: true, ..Default::default() };
        c.projects.insert("p1".into(), "/repo".into());
        c.repos.insert("r1".into(), "/repo-r1".into());
        c.save(&paths).unwrap();
        assert_eq!(RunnerConfig::load(&paths), c);
        write_token(&paths, "hive_dev_x").unwrap();
        assert_eq!(read_token(&paths).as_deref(), Some("hive_dev_x"));
        assert_eq!(c.max_runs(), 2);
    }

    #[test]
    fn max_runs_are_clamped() {
        assert_eq!(clamp_max_runs(0), 1);
        assert_eq!(clamp_max_runs(5), 5);
        assert_eq!(clamp_max_runs(64), 64);
        assert_eq!(clamp_max_runs(65), 64);
        assert_eq!(clamp_max_runs(u64::MAX), 64);
    }
}
