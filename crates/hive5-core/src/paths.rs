//! State directory and socket locations (docs/HIVE5-CORE.md §2.3). Same rules as the TypeScript
//! `defaultSocketPath()` / `defaultStateDir()`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Environment snapshot used to resolve paths (testable without touching the process env).
#[derive(Debug, Clone, Default)]
pub struct PathEnv {
    pub vars: HashMap<String, String>,
    pub home: PathBuf,
}

impl PathEnv {
    pub fn from_process() -> Self {
        let vars: HashMap<String, String> = std::env::vars().collect();
        let home = vars.get("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"));
        Self { vars, home }
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.vars.get(key).map(String::as_str).filter(|v| !v.is_empty())
    }
}

pub fn default_state_dir(env: &PathEnv) -> PathBuf {
    if let Some(d) = env.get("HIVE5_CORE_STATE_DIR") {
        return PathBuf::from(d);
    }
    if cfg!(target_os = "macos") {
        return env.home.join("Library/Application Support/hive5-core");
    }
    if cfg!(windows) {
        let base = env.get("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| env.home.join("AppData\\Local"));
        return base.join("hive5-core");
    }
    let base = env.get("XDG_STATE_HOME").map(PathBuf::from).unwrap_or_else(|| env.home.join(".local/state"));
    base.join("hive5-core")
}

/// Socket path. `state_overridden` = the state dir was given explicitly (`--state-dir`), which —
/// like `HIVE5_CORE_STATE_DIR` — makes the socket default to `<state>/run/hive5-core.sock`.
pub fn default_socket(env: &PathEnv, state_dir: &Path, state_overridden: bool) -> PathBuf {
    if let Some(s) = env.get("HIVE5_CORE_SOCKET") {
        return PathBuf::from(s);
    }
    // Windows: a per-user named pipe — same name as `defaultSocketPath()` (TS) and the desktop app
    if cfg!(windows) && !state_overridden && env.get("HIVE5_CORE_STATE_DIR").is_none() {
        let user = env.get("USERNAME").unwrap_or("user");
        return PathBuf::from(format!(r"\\.\pipe\hive5-core-{user}"));
    }
    if cfg!(target_os = "linux") && !state_overridden && env.get("HIVE5_CORE_STATE_DIR").is_none() {
        if let Some(rt) = env.get("XDG_RUNTIME_DIR") {
            return PathBuf::from(rt).join("hive5-core/hive5-core.sock");
        }
    }
    state_dir.join("run/hive5-core.sock")
}

/// Resolved locations of one daemon instance.
#[derive(Debug, Clone)]
pub struct Paths {
    pub state: PathBuf,
    pub socket: PathBuf,
}

impl Paths {
    pub fn resolve(state: Option<&Path>, socket: Option<&Path>) -> Self {
        let env = PathEnv::from_process();
        Self::resolve_with(&env, state, socket)
    }

    pub fn resolve_with(env: &PathEnv, state: Option<&Path>, socket: Option<&Path>) -> Self {
        let state_dir = state.map(Path::to_path_buf).unwrap_or_else(|| default_state_dir(env));
        let socket = socket.map(Path::to_path_buf).unwrap_or_else(|| default_socket(env, &state_dir, state.is_some()));
        Self { state: state_dir, socket }
    }

    pub fn sessions(&self) -> PathBuf {
        self.state.join("sessions")
    }
    pub fn session_dir(&self, id: &str) -> PathBuf {
        self.sessions().join(id)
    }
    pub fn journal(&self) -> PathBuf {
        self.state.join("journal")
    }
    pub fn logs(&self) -> PathBuf {
        self.state.join("logs")
    }
    pub fn lock_file(&self) -> PathBuf {
        self.state.join("daemon.lock")
    }
    pub fn daemon_json(&self) -> PathBuf {
        self.state.join("daemon.json")
    }
    pub fn config_json(&self) -> PathBuf {
        self.state.join("config.json")
    }
    pub fn runner_json(&self) -> PathBuf {
        self.state.join("runner.json")
    }
    pub fn runner_token(&self) -> PathBuf {
        self.state.join("runner.token")
    }
    pub fn runner_dir(&self) -> PathBuf {
        self.state.join("runner")
    }
    pub fn downloads(&self) -> PathBuf {
        self.state.join("downloads")
    }
    /// git worktrees of device runs that share a project with another active run
    pub fn worktrees(&self) -> PathBuf {
        self.state.join("worktrees")
    }
    pub fn scratch(&self) -> PathBuf {
        self.state.join("scratch")
    }
    pub fn homes(&self) -> PathBuf {
        self.state.join("homes")
    }
    /// Root of the per-session exchange dirs of run-as sessions (mcp.json, prompt file, permission
    /// socket): traversable for session uids, unlike `sessions/` which stays daemon-only.
    pub fn session_runs(&self) -> PathBuf {
        self.state.join("srun")
    }
    pub fn session_run_dir(&self, id: &str) -> PathBuf {
        self.session_runs().join(id)
    }
    pub fn uids_json(&self) -> PathBuf {
        self.state.join("uids.json")
    }
    /// Short socket dir used when a per-session socket path would be too long for `sun_path`.
    pub fn short_sockets(&self) -> PathBuf {
        self.state.join("run/p")
    }
}

/// Max usable `sun_path` length (bytes, without the trailing NUL).
pub const MAX_SOCKET_PATH: usize = if cfg!(target_os = "linux") { 107 } else { 103 };

pub fn check_socket_path(path: &Path) -> Result<(), String> {
    let len = path.as_os_str().len();
    if len > MAX_SOCKET_PATH {
        return Err(format!("Ścieżka gniazda jest za długa ({len} > {MAX_SOCKET_PATH} bajtów): {} — użyj --socket z krótszą ścieżką", path.display()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn env(pairs: &[(&str, &str)]) -> PathEnv {
        PathEnv { vars: pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), home: PathBuf::from("/home/u") }
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn linux_defaults() {
        let e = env(&[("XDG_RUNTIME_DIR", "/run/user/1000")]);
        let p = Paths::resolve_with(&e, None, None);
        assert_eq!(p.state, PathBuf::from("/home/u/.local/state/hive5-core"));
        assert_eq!(p.socket, PathBuf::from("/run/user/1000/hive5-core/hive5-core.sock"));

        let e = env(&[("XDG_RUNTIME_DIR", "/run/user/1000"), ("HIVE5_CORE_STATE_DIR", "/data/core")]);
        let p = Paths::resolve_with(&e, None, None);
        assert_eq!(p.socket, PathBuf::from("/data/core/run/hive5-core.sock"));

        let e = env(&[("XDG_RUNTIME_DIR", "/run/user/1000")]);
        let p = Paths::resolve_with(&e, Some(Path::new("/tmp/s")), None);
        assert_eq!(p.socket, PathBuf::from("/tmp/s/run/hive5-core.sock"));

        let e = env(&[("HIVE5_CORE_SOCKET", "/x.sock"), ("XDG_STATE_HOME", "/st")]);
        let p = Paths::resolve_with(&e, None, None);
        assert_eq!(p.state, PathBuf::from("/st/hive5-core"));
        assert_eq!(p.socket, PathBuf::from("/x.sock"));
    }

    #[test]
    fn socket_length_check() {
        assert!(check_socket_path(Path::new("/tmp/a.sock")).is_ok());
        let long = format!("/tmp/{}.sock", "x".repeat(200));
        assert!(check_socket_path(Path::new(&long)).is_err());
    }
}
