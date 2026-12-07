//! Runner mode (docs/HIVE5-CORE.md §10): the daemon connects to Hive5's `/ws/runner` with a
//! device token and executes server jobs as local agent sessions.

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
use crate::types::CoreRunnerInfo;
use crate::util::now_iso;

pub const RUNNER_PROTOCOL: u32 = 2;
pub const DEFAULT_MAX_RUNS: u32 = 2;

/// `<state>/runner.json`
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunnerConfig {
    pub server: Option<String>,
    pub device_id: Option<String>,
    pub name: Option<String>,
    /// project id → local path: before PLQ-455 the only mapping, now the fallback for the
    /// project's primary repository (D36)
    pub projects: BTreeMap<String, String>,
    /// PLQ-455 (D36): project repository id → local path
    pub repos: BTreeMap<String, String>,
    pub max_concurrent_runs: Option<u32>,
    pub enabled: bool,
    /// herdr opt-in of this device, as last sent by the server (`device.settings`, §17)
    pub herdr: crate::herdr::HerdrSettings,
    /// Orca opt-in of this device, as last sent by the server (`device.settings`, §17.9)
    pub orca: crate::workspace::IntegrationSettings,
    /// Rex opt-in of this device, as last sent by the server (`device.settings`, §17.10)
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
        self.max_concurrent_runs.unwrap_or(DEFAULT_MAX_RUNS).clamp(1, 64)
    }
}

pub fn read_token(paths: &Paths) -> Option<String> {
    std::fs::read_to_string(paths.runner_token()).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn write_token(paths: &Paths, token: &str) -> std::io::Result<()> {
    store::write_private(&paths.runner_token(), format!("{token}\n").as_bytes())
}

/// `wss://host/ws/runner` from the server base URL (`https://host`).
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

/// Shared, observable runner state.
pub struct RunnerShared {
    pub info: Mutex<CoreRunnerInfo>,
    /// `providers.report` (PLQ-587): send `device.providers` now, not at the next 15-minute tick
    pub report_providers: tokio::sync::Notify,
}

impl RunnerShared {
    pub fn set_state(&self, state: &str, error: Option<String>) {
        let mut i = self.info.lock().unwrap_or_else(|e| e.into_inner());
        i.state = state.into();
        if state == "online" {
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
        self.info.lock().unwrap_or_else(|e| e.into_inner()).active_runs = n;
    }

    pub fn set_device(&self, id: &str) {
        self.info.lock().unwrap_or_else(|e| e.into_inner()).device_id = Some(id.to_string());
    }
}

pub struct RunnerHandle {
    shared: Arc<RunnerShared>,
    stop: watch::Sender<bool>,
}

impl RunnerHandle {
    pub fn info(&self) -> CoreRunnerInfo {
        self.shared.info.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn stop(&self) {
        let _ = self.stop.send(true);
    }

    /// Ask the connection to report this device's provider logins now (`providers.report`, e.g.
    /// right after the desktop app signed in to Claude). Asked while offline, it adds at most one
    /// extra report after the next hello (which reports on its first tick anyway).
    pub fn report_providers(&self) {
        self.shared.report_providers.notify_one();
    }

    /// Runner info when no runner task is running.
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

/// Start the runner task (replacing a running one).
pub fn start(d: &Arc<Daemon>) -> RpcResult<CoreRunnerInfo> {
    let cfg = RunnerConfig::load(&d.paths);
    d.set_extra_roots(project_roots(&cfg));
    let token = read_token(&d.paths).ok_or_else(|| RpcError::invalid_state(ErrorReason::RunnerNotConfigured, "No device token: pair the device"))?;
    let server = cfg.server.clone().ok_or_else(|| RpcError::invalid_state(ErrorReason::RunnerNotConfigured, "No Hive5 server address"))?;
    let url = ws_url(&server)?;
    if let Some(old) = d.runner.lock().unwrap_or_else(|e| e.into_inner()).take() {
        old.stop();
    }
    let info = CoreRunnerInfo {
        state: "connecting".into(),
        server: Some(server.clone()),
        device_id: cfg.device_id.clone(),
        projects: cfg.projects.clone(),
        repos: cfg.repos.clone(),
        max_concurrent_runs: cfg.max_runs(),
        ..CoreRunnerInfo::disabled()
    };
    let shared = Arc::new(RunnerShared { info: Mutex::new(info.clone()), report_providers: tokio::sync::Notify::new() });
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = RunnerHandle { shared: shared.clone(), stop: stop_tx };
    *d.runner.lock().unwrap_or_else(|e| e.into_inner()) = Some(handle);
    tokio::spawn(client::run(d.clone(), shared, stop_rx, client::Connection { url, server, token }));
    Ok(info)
}

/// Boot: start the runner when `--runner` was given and runner.json is enabled.
pub fn start_if_enabled(d: &Arc<Daemon>) {
    let cfg = RunnerConfig::load(&d.paths);
    d.set_extra_roots(project_roots(&cfg));
    if d.runner_enabled && cfg.enabled {
        if let Err(e) = start(d) {
            tracing::warn!(error = %e, "runner not started");
        }
    }
}

#[derive(Debug, Clone, Deserialize, schemars::JsonSchema)]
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

/// Merge `id → path | null` into a mapping: paths must be existing absolute directories (stored
/// canonical), null removes the entry. `what` names the mapping in the error ("projektu").
fn merge_paths(map: &mut BTreeMap<String, String>, patch: BTreeMap<String, Option<String>>, what: &str) -> RpcResult<()> {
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
                let canon = std::fs::canonicalize(&pb).unwrap_or(pb);
                map.insert(id, canon.to_string_lossy().into_owned());
            }
            None => {
                map.remove(&id);
            }
        }
    }
    Ok(())
}

pub async fn configure(d: &Arc<Daemon>, p: ConfigureParams) -> RpcResult<CoreRunnerInfo> {
    ws_url(&p.server)?;
    if p.device_token.trim().is_empty() || p.device_token.len() > 200 {
        return Err(RpcError::invalid_params("Invalid device token"));
    }
    let mut cfg = RunnerConfig::load(&d.paths);
    cfg.server = Some(p.server.trim().trim_end_matches('/').to_string());
    merge_paths(&mut cfg.projects, p.projects.unwrap_or_default(), "project")?;
    merge_paths(&mut cfg.repos, p.repos.unwrap_or_default(), "repository")?;
    if let Some(n) = p.max_concurrent_runs {
        cfg.max_concurrent_runs = Some(n.clamp(1, 64));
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
        if let Some(old) = d.runner.lock().unwrap_or_else(|e| e.into_inner()).take() {
            old.stop();
        }
        Ok(d.runner_info())
    }
}

pub async fn disable(d: &Arc<Daemon>, forget: bool) -> RpcResult<CoreRunnerInfo> {
    if let Some(old) = d.runner.lock().unwrap_or_else(|e| e.into_inner()).take() {
        old.stop();
    }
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
}
