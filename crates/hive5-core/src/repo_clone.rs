use std::collections::{HashMap, VecDeque};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::sync::watch;

use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::rpc::conn::ConnHandle;

pub const MAX_CLONES: usize = 4;
pub const ALLOWED_PROTOCOLS: &str = "https:ssh";
pub const DEFAULT_ROOT_NAME: &str = "Hive5";
const CLONE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const ORIGIN_TIMEOUT: Duration = Duration::from_secs(15);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);
const MAX_URL: usize = 2048;
const MAX_DIR: usize = 4096;
const MAX_ID: usize = 100;
const MAX_BRANCH: usize = 200;
const MAX_LINE: usize = 4096;
const STDERR_TAIL: usize = 40;
const PARTIAL_SUFFIX: &str = ".partial";
const HARDEN: [&str; 10] = [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "submodule.recurse=false",
    "-c",
    "http.lowSpeedLimit=1000",
    "-c",
    "http.lowSpeedTime=120",
];
const SCRUBBED_ENV: [&str; 9] = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_TEMPLATE_DIR",
    "GIT_EXEC_PATH",
];

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RepoCloneParams {
    pub repo_id: String,
    pub url: String,
    #[serde(default)]
    pub branch: Option<String>,
    pub dir: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepoCloneResult {
    pub clone_id: String,
    pub dir: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct RepoCloneCancelResult {
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ClonePhase {
    Starting,
    Counting,
    Compressing,
    Receiving,
    Resolving,
    Checkout,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CloneErrorCode {
    NoAccess,
    BranchNotFound,
    TargetNotEmpty,
    DiskFull,
    GitMissing,
    Network,
    Timeout,
    Cancelled,
    OriginMismatch,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepoCloneProgressNotification {
    pub clone_id: String,
    pub repo_id: String,
    pub phase: ClonePhase,
    pub percent: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepoCloneDoneNotification {
    pub clone_id: String,
    pub repo_id: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<CloneErrorCode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloneFailure {
    pub code: CloneErrorCode,
    pub message: String,
}

impl CloneFailure {
    fn new(code: CloneErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloneSpec {
    pub url: String,
    pub branch: Option<String>,
    pub dir: PathBuf,
}

struct Running {
    repo_id: String,
    dir: PathBuf,
    cancel: watch::Sender<bool>,
}

#[derive(Default)]
pub struct CloneHub {
    running: Mutex<HashMap<String, Running>>,
}

impl CloneHub {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Running>> {
        self.running.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn reserve(&self, clone_id: &str, repo_id: &str, dir: &Path) -> RpcResult<watch::Receiver<bool>> {
        let mut running = self.lock();
        if running.values().any(|r| r.repo_id == repo_id || r.dir == dir) {
            return Err(RpcError::limit(ErrorReason::QueueFull, "This repository is already being cloned"));
        }
        if running.len() >= MAX_CLONES {
            return Err(RpcError::limit(ErrorReason::QueueFull, format!("At most {MAX_CLONES} clones run at once")));
        }
        let (tx, rx) = watch::channel(false);
        running.insert(clone_id.to_string(), Running { repo_id: repo_id.to_string(), dir: dir.to_path_buf(), cancel: tx });
        drop(running);
        Ok(rx)
    }

    pub fn cancel(&self, clone_id: &str) -> bool {
        self.lock().get(clone_id).is_some_and(|r| r.cancel.send(true).is_ok())
    }

    pub fn cancel_all(&self) {
        for r in self.lock().values() {
            let _ = r.cancel.send(true);
        }
    }

    fn finish(&self, clone_id: &str) {
        self.lock().remove(clone_id);
    }
}

pub fn default_root(configured: Option<&str>) -> Option<String> {
    if let Some(root) = configured.map(str::trim).filter(|r| Path::new(r).is_absolute()) {
        return Some(root.to_string());
    }
    let home = ["HOME", "USERPROFILE"].iter().find_map(|k| std::env::var_os(k).filter(|h| !h.is_empty() && h.as_os_str() != std::ffi::OsStr::new("/")))?;
    Some(PathBuf::from(home).join(DEFAULT_ROOT_NAME).to_string_lossy().into_owned())
}

pub fn check_url(url: &str) -> Result<(), String> {
    if url.is_empty() || url.len() > MAX_URL || url.starts_with('-') || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid repository address".into());
    }
    let with_scheme = url.strip_prefix("https://").map(|r| (r, true)).or_else(|| url.strip_prefix("ssh://").map(|r| (r, false)));
    if let Some((rest, https)) = with_scheme {
        let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
        let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
        if https && authority.contains('@') {
            return Err("A repository address must not carry credentials".into());
        }
        if host.is_empty() || path.trim_matches('/').is_empty() {
            return Err("Invalid repository address".into());
        }
        return Ok(());
    }
    if !url.contains("://") {
        if let Some((user_host, path)) = url.split_once(':') {
            let host = user_host.split_once('@').map_or("", |(_, h)| h);
            if user_host.contains('@') && !host.is_empty() && !user_host.contains('/') && !path.trim_matches('/').is_empty() {
                return Ok(());
            }
        }
    }
    Err("Only https:// and ssh addresses can be cloned".into())
}

pub fn check_branch(branch: &str) -> Result<(), String> {
    let ok = !branch.is_empty()
        && branch.len() <= MAX_BRANCH
        && !branch.starts_with(['-', '/', '.'])
        && !branch.ends_with(['/', '.'])
        && !branch.ends_with(".lock")
        && !branch.contains("..")
        && !branch.contains("//")
        && branch.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-' | b'+'));
    if ok {
        Ok(())
    } else {
        Err("Invalid branch name".into())
    }
}

pub fn check_dir(dir: &str, root: Option<&str>, state_dir: &Path) -> Result<PathBuf, String> {
    let given = Path::new(dir);
    if dir.is_empty() || dir.len() > MAX_DIR || dir.chars().any(char::is_control) {
        return Err("Invalid target folder".into());
    }
    if given.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) || given.file_name().is_none() {
        return Err("Invalid target folder".into());
    }
    let p = if given.is_absolute() {
        given.to_path_buf()
    } else if given.components().all(|c| matches!(c, Component::Normal(_))) {
        Path::new(root.ok_or("No folder for clones: set cloneRoot in runner.json or choose a folder")?).join(given)
    } else {
        return Err("Invalid target folder".into());
    };
    let state = std::fs::canonicalize(state_dir).unwrap_or_else(|_| state_dir.to_path_buf());
    if p.starts_with(state_dir) || p.starts_with(&state) {
        return Err("The target folder must not be inside the Hive5 Core state directory".into());
    }
    Ok(p)
}

fn check_repo_id(id: &str) -> Result<(), String> {
    if id.trim().is_empty() || id.len() > MAX_ID || id.chars().any(char::is_control) {
        Err("Invalid repository id".into())
    } else {
        Ok(())
    }
}

pub fn partial_path(dir: &Path) -> PathBuf {
    let mut name = dir.file_name().unwrap_or_default().to_os_string();
    name.push(PARTIAL_SUFFIX);
    dir.with_file_name(name)
}

pub fn parse_progress(line: &str) -> Option<(ClonePhase, Option<u8>)> {
    let line = line.trim().strip_prefix("remote:").map_or_else(|| line.trim(), str::trim);
    let (label, rest) = line.split_once(':')?;
    let phase = match label.trim() {
        "Enumerating objects" | "Counting objects" => ClonePhase::Counting,
        "Compressing objects" => ClonePhase::Compressing,
        "Receiving objects" => ClonePhase::Receiving,
        "Resolving deltas" => ClonePhase::Resolving,
        "Updating files" | "Checking out files" => ClonePhase::Checkout,
        _ => return None,
    };
    let percent = rest.trim().split_once('%').and_then(|(n, _)| n.trim().parse::<u8>().ok()).map(|n| n.min(100));
    Some((phase, percent))
}

const BRANCH_MISSING: &[&str] = &["remote branch", "not found in upstream"];
const DISK_FULL: &[&str] = &["no space left on device", "disk quota exceeded"];
const NETWORK: &[&str] =
    &["could not resolve host", "failed to connect", "connection refused", "connection timed out", "network is unreachable", "operation timed out"];
const NO_ACCESS: &[&str] = &[
    "repository not found",
    "could not read username",
    "could not read password",
    "authentication failed",
    "permission denied",
    "terminal prompts disabled",
    "host key verification failed",
    "access denied",
    "returned error: 401",
    "returned error: 403",
    "could not read from remote repository",
];
const NETWORK_LATE: &[&str] = &["unable to access", "early eof", "the remote end hung up", "rpc failed"];

pub fn classify(lines: &[String]) -> CloneFailure {
    let all = lines.join("\n").to_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| all.contains(n));
    let code = if BRANCH_MISSING.iter().all(|n| all.contains(n)) {
        CloneErrorCode::BranchNotFound
    } else if has(DISK_FULL) {
        CloneErrorCode::DiskFull
    } else if has(NETWORK) {
        CloneErrorCode::Network
    } else if has(NO_ACCESS) {
        CloneErrorCode::NoAccess
    } else if has(NETWORK_LATE) {
        CloneErrorCode::Network
    } else {
        CloneErrorCode::Failed
    };
    let line = lines.iter().rev().find(|l| l.starts_with("fatal:") || l.starts_with("error:")).or_else(|| lines.last());
    let message = line.map(|l| crate::review_git::clean_error(l)).filter(|m| !m.is_empty()).unwrap_or_else(|| "git clone failed".to_string());
    CloneFailure::new(code, message)
}

fn io_failure(e: &std::io::Error, what: &str) -> CloneFailure {
    let text = e.to_string();
    if DISK_FULL.iter().any(|n| text.to_lowercase().contains(n)) {
        return CloneFailure::new(CloneErrorCode::DiskFull, format!("{what}: {text}"));
    }
    CloneFailure::new(CloneErrorCode::Failed, format!("{what}: {text}"))
}

async fn is_empty_dir(p: &Path) -> std::io::Result<bool> {
    let mut rd = tokio::fs::read_dir(p).await?;
    Ok(rd.next_entry().await?.is_none())
}

async fn prepare_target(dir: &Path) -> Result<PathBuf, CloneFailure> {
    match tokio::fs::symlink_metadata(dir).await {
        Ok(m) if !m.is_dir() => return Err(CloneFailure::new(CloneErrorCode::TargetNotEmpty, format!("{} exists and is not a folder", dir.display()))),
        Ok(_) => {
            if !is_empty_dir(dir).await.map_err(|e| io_failure(&e, "Cannot read the target folder"))? {
                return Err(CloneFailure::new(CloneErrorCode::TargetNotEmpty, format!("The folder {} is not empty", dir.display())));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(io_failure(&e, "Cannot read the target folder")),
    }
    let partial = partial_path(dir);
    if tokio::fs::symlink_metadata(&partial).await.is_ok() {
        return Err(CloneFailure::new(
            CloneErrorCode::TargetNotEmpty,
            format!("{} is left over from an earlier clone: remove it and try again", partial.display()),
        ));
    }
    if let Some(parent) = dir.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| io_failure(&e, "Cannot create the folder"))?;
    }
    Ok(partial)
}

fn git_command(protocols: &str) -> Result<tokio::process::Command, String> {
    let mut cmd = crate::host_tools::git()?;
    cmd.args(HARDEN);
    for k in SCRUBBED_ENV {
        cmd.env_remove(k);
    }
    cmd.env("GIT_ALLOW_PROTOCOL", protocols)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    Ok(cmd)
}

#[cfg(unix)]
fn kill_group(pid: Option<u32>) {
    if let Some(pid) = pid.and_then(|p| i32::try_from(p).ok()) {
        let _ = nix::sys::signal::killpg(nix::unistd::Pid::from_raw(pid), nix::sys::signal::Signal::SIGKILL);
    }
}

#[cfg(not(unix))]
fn kill_group(_pid: Option<u32>) {}

struct Reader {
    pending: Vec<u8>,
    tail: VecDeque<String>,
}

impl Reader {
    fn line(&mut self, on_progress: &mut impl FnMut(ClonePhase, Option<u8>)) {
        let text = String::from_utf8_lossy(&self.pending).trim().to_string();
        self.pending.clear();
        if text.is_empty() {
            return;
        }
        if let Some((phase, percent)) = parse_progress(&text) {
            on_progress(phase, percent);
            return;
        }
        if self.tail.len() == STDERR_TAIL {
            self.tail.pop_front();
        }
        self.tail.push_back(text);
    }
}

async fn run_git(
    spec: &CloneSpec,
    partial: &Path,
    protocols: &str,
    mut cancel: watch::Receiver<bool>,
    mut on_progress: impl FnMut(ClonePhase, Option<u8>) + Send,
) -> Result<(), CloneFailure> {
    let mut cmd = git_command(protocols).map_err(|e| CloneFailure::new(CloneErrorCode::GitMissing, e))?;
    cmd.args(["clone", "--progress", "--filter=blob:none", "--no-recurse-submodules", "--origin", "origin"]);
    if let Some(b) = &spec.branch {
        cmd.arg("--branch").arg(b);
    }
    cmd.arg("--").arg(&spec.url).arg(partial).stdout(Stdio::null()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            CloneFailure::new(CloneErrorCode::GitMissing, "git is not installed on this device")
        } else {
            CloneFailure::new(CloneErrorCode::Failed, format!("Cannot run git: {e}"))
        }
    })?;
    let pid = child.id();
    let mut stderr = child.stderr.take().ok_or_else(|| CloneFailure::new(CloneErrorCode::Failed, "git without stderr"))?;
    let work = async move {
        let mut r = Reader { pending: Vec::new(), tail: VecDeque::new() };
        let mut buf = vec![0u8; 8192];
        loop {
            let n = stderr.read(&mut buf).await.unwrap_or(0);
            if n == 0 {
                break;
            }
            for &b in &buf[..n] {
                if b == b'\r' || b == b'\n' {
                    r.line(&mut on_progress);
                } else if r.pending.len() < MAX_LINE {
                    r.pending.push(b);
                }
            }
        }
        r.line(&mut on_progress);
        let ok = child.wait().await.is_ok_and(|s| s.success());
        (ok, Vec::from(r.tail))
    };
    let cancelled = async {
        while !*cancel.borrow_and_update() {
            if cancel.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    };
    tokio::select! {
        (ok, tail) = work => if ok { Ok(()) } else { Err(classify(&tail)) },
        () = cancelled => {
            kill_group(pid);
            Err(CloneFailure::new(CloneErrorCode::Cancelled, "The clone was cancelled"))
        }
        () = tokio::time::sleep(CLONE_TIMEOUT) => {
            kill_group(pid);
            Err(CloneFailure::new(CloneErrorCode::Timeout, "The clone took longer than 30 minutes"))
        }
    }
}

async fn origin_of(dir: &Path) -> Option<String> {
    let mut cmd = git_command("").ok()?;
    cmd.arg("-C").arg(dir).args(["config", "--local", "--get", "remote.origin.url"]).stdout(Stdio::piped()).stderr(Stdio::null());
    let out = tokio::time::timeout(ORIGIN_TIMEOUT, cmd.output()).await.ok()?.ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

async fn remove_quietly(p: &Path) {
    for _ in 0..10 {
        match tokio::fs::remove_dir_all(p).await {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => tokio::time::sleep(Duration::from_millis(100)).await,
            _ => return,
        }
    }
}

async fn finish_target(spec: &CloneSpec, partial: &Path) -> Result<PathBuf, CloneFailure> {
    if tokio::fs::symlink_metadata(&spec.dir).await.is_ok() {
        tokio::fs::remove_dir(&spec.dir)
            .await
            .map_err(|_| CloneFailure::new(CloneErrorCode::TargetNotEmpty, format!("The folder {} is not empty", spec.dir.display())))?;
    }
    tokio::fs::rename(partial, &spec.dir).await.map_err(|e| io_failure(&e, "Cannot move the clone into place"))?;
    if !crate::review_git::is_repository(&spec.dir) {
        return Err(CloneFailure::new(CloneErrorCode::Failed, "The clone is not a git repository"));
    }
    if origin_of(&spec.dir).await.as_deref() != Some(spec.url.as_str()) {
        remove_quietly(&spec.dir).await;
        return Err(CloneFailure::new(CloneErrorCode::OriginMismatch, "The clone's origin is not the requested repository"));
    }
    Ok(std::fs::canonicalize(&spec.dir).unwrap_or_else(|_| spec.dir.clone()))
}

pub async fn clone_repo(
    spec: &CloneSpec,
    protocols: &str,
    cancel: watch::Receiver<bool>,
    on_progress: impl FnMut(ClonePhase, Option<u8>) + Send,
) -> Result<PathBuf, CloneFailure> {
    let partial = prepare_target(&spec.dir).await?;
    if let Err(f) = run_git(spec, &partial, protocols, cancel, on_progress).await {
        remove_quietly(&partial).await;
        return Err(f);
    }
    match finish_target(spec, &partial).await {
        Ok(p) => Ok(p),
        Err(f) => {
            remove_quietly(&partial).await;
            Err(f)
        }
    }
}

struct Throttle {
    last: Option<(ClonePhase, Option<u8>, Instant)>,
}

impl Throttle {
    fn pass(&mut self, phase: ClonePhase, percent: Option<u8>) -> bool {
        let now = Instant::now();
        let send = match self.last {
            None => true,
            Some((p, pc, at)) => p != phase || (pc != percent && (now.duration_since(at) >= PROGRESS_INTERVAL || percent == Some(100))),
        };
        if send {
            self.last = Some((phase, percent, now));
        }
        send
    }
}

fn notify<T: Serialize>(conn: &ConnHandle, method: &str, payload: &T) {
    if let Ok(v) = serde_json::to_value(payload) {
        conn.notify(method, v);
    }
}

pub fn start(d: &Arc<Daemon>, conn: Arc<ConnHandle>, p: RepoCloneParams) -> RpcResult<RepoCloneResult> {
    check_repo_id(&p.repo_id).map_err(RpcError::invalid_params)?;
    check_url(&p.url).map_err(RpcError::invalid_params)?;
    if let Some(b) = &p.branch {
        check_branch(b).map_err(RpcError::invalid_params)?;
    }
    let root = default_root(crate::runner::RunnerConfig::load(&d.paths).clone_root.as_deref());
    let dir = check_dir(&p.dir, root.as_deref(), &d.paths.state).map_err(RpcError::invalid_params)?;
    let clone_id = crate::util::short_id("clone");
    let cancel = d.clones.reserve(&clone_id, &p.repo_id, &dir)?;
    let spec = CloneSpec { url: p.url, branch: p.branch, dir: dir.clone() };
    let d2 = d.clone();
    let (id, repo_id) = (clone_id.clone(), p.repo_id);
    tokio::spawn(async move {
        tracing::info!(clone = %id, repo = %repo_id, "repository clone started");
        let start = RepoCloneProgressNotification { clone_id: id.clone(), repo_id: repo_id.clone(), phase: ClonePhase::Starting, percent: None };
        notify(&conn, "repo.clone.progress", &start);
        let mut throttle = Throttle { last: Some((ClonePhase::Starting, None, Instant::now())) };
        let progress_conn = conn.clone();
        let (pid, prepo) = (id.clone(), repo_id.clone());
        let on_progress = move |phase, percent| {
            if throttle.pass(phase, percent) {
                notify(&progress_conn, "repo.clone.progress", &RepoCloneProgressNotification { clone_id: pid.clone(), repo_id: prepo.clone(), phase, percent });
            }
        };
        let result = clone_repo(&spec, ALLOWED_PROTOCOLS, cancel, on_progress).await;
        d2.clones.finish(&id);
        let done = match result {
            Ok(path) => {
                tracing::info!(clone = %id, repo = %repo_id, "repository clone finished");
                RepoCloneDoneNotification { clone_id: id, repo_id, ok: true, path: Some(path.to_string_lossy().into_owned()), code: None, message: None }
            }
            Err(f) => {
                tracing::info!(clone = %id, repo = %repo_id, code = ?f.code, "repository clone failed");
                RepoCloneDoneNotification { clone_id: id, repo_id, ok: false, path: None, code: Some(f.code), message: Some(f.message) }
            }
        };
        notify(&conn, "repo.clone.done", &done);
    });
    Ok(RepoCloneResult { clone_id, dir: dir.to_string_lossy().into_owned() })
}

#[cfg(test)]
mod tests;
