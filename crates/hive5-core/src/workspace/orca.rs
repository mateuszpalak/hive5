//! Orca integration (docs/HIVE5-CORE.md §17.9, PLQ-544, D54): the second [`ExternalWorkspace`]
//! adapter, **import only** so far (the export of Hive5 sessions into Orca is PLQ-545).
//!
//! Orca (<https://github.com/stablyai/orca>, MIT) is a desktop "IDE for agents" with a headless
//! runtime. Its local socket protocol is undocumented, so the adapter talks to the `orca` CLI and
//! only ever runs these read-only commands:
//!
//! - `orca status --json`: is the runtime reachable, which version (the probe);
//! - `orca agent list --json` and `orca terminal list --json`: the agents and the terminals they
//!   run in (the import);
//! - `orca terminal read --terminal <handle> --screen --json`: what one terminal shows (the
//!   preview).
//!
//! Every call has a timeout and a cap on the output it reads, runs without a shell and without
//! stdin, and its answer is **data**: ids are checked before they reach an argv, texts are trimmed
//! and stripped of control characters, nothing the tool says is executed or grants authority.
//!
//! The CLI is found as `orcaPath` in `config.json`, else `orca` on `PATH`, else the launcher the
//! Orca app installs (`~/.orca/cli/bin/orca`, or under `ORCA_USER_DATA_PATH`).

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::io::AsyncReadExt;

use super::{CheckError, ExportCandidate, ExternalWorkspace, ImportHub, ImportSnapshot, IntegrationSettings, LocalSession, Probe};

/// `LocalSession.source`, the settings key and the experimental feature id (D54)
pub const ID: &str = "orca";
/// the only Orca host the import lists (agents on paired / SSH hosts are not this computer's)
pub const LOCAL_HOST: &str = "local";

/// how long one CLI call may take (each one starts a Node process)
const CALL_TIMEOUT: Duration = Duration::from_secs(8);
/// the most a CLI call may print before it is cut off (and its answer refused)
const MAX_OUTPUT: usize = 2 * 1024 * 1024;
/// a pass every 5 s, not 2 s like herdr: every call starts a process
const TICK: Duration = Duration::from_secs(5);
/// `orca status` again after this long while Orca answers (every tick while it does not)
const PROBE_EVERY: Duration = Duration::from_secs(30);
const MAX_IMPORTED: usize = 200;
const MAX_READ_LINES: u32 = 400;
const MAX_HANDLE: usize = 64;

/// `orca:local:<terminal handle>`
pub fn local_id(handle: &str) -> String {
    format!("{ID}:{LOCAL_HOST}:{handle}")
}

/// A terminal handle Orca issued (`term_<uuid>`): the only thing from Orca that reaches an argv.
pub fn valid_handle(h: &str) -> bool {
    h.len() <= MAX_HANDLE
        && h.strip_prefix("term_").is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

/// `orca:local:<handle>` → the handle.
pub fn parse_local_id(id: &str) -> Option<&str> {
    let handle = id.strip_prefix(ID)?.strip_prefix(':')?.strip_prefix(LOCAL_HOST)?.strip_prefix(':')?;
    valid_handle(handle).then_some(handle)
}

/// A text from Orca for people: no control characters, trimmed, bounded.
fn clean(s: &str, max: usize) -> String {
    let flat: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    crate::util::truncate_chars(flat.trim(), max)
}

fn opt_text(v: &Value, key: &str, max: usize) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(|s| clean(s, max)).filter(|s| !s.is_empty())
}

/// Orca's agent state → [`LocalSession::status`]. `waiting` is Orca's "waiting for the next
/// prompt" (the turn is over), i.e. idle; `blocked` waits for a person (a permission prompt).
pub fn map_state(state: &str) -> &'static str {
    match state {
        "working" => "working",
        "blocked" => "blocked",
        "waiting" | "idle" => "idle",
        "done" => "done",
        _ => "unknown",
    }
}

/// `agent list` + `terminal list` results → local sessions: every agent of this computer that
/// runs in a live terminal (its state from `agent list`), plus terminals Orca knows an agent runs
/// in but that have not reported a state yet (`unknown`). Chats (no terminal) are not imported.
pub fn map_sessions(agents: &Value, terminals: &Value) -> Vec<LocalSession> {
    let empty = Vec::new();
    let terms = terminals.get("terminals").and_then(Value::as_array).unwrap_or(&empty);
    let agents = agents.get("agents").and_then(Value::as_array).unwrap_or(&empty);
    let local = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).is_none_or(|h| h == LOCAL_HOST);
    // terminal by its pane key (`<tabId>:<leafId>`, what `agent list` names)
    let pane_key = |t: &Value| Some(format!("{}:{}", t.get("tabId")?.as_str()?, t.get("leafId")?.as_str()?));
    let usable = |t: &&Value| {
        local(t, "executionHostId")
            && t.get("orphaned").and_then(Value::as_bool) != Some(true)
            && t.get("handle").and_then(Value::as_str).is_some_and(valid_handle)
    };
    let mut out: Vec<LocalSession> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut push = |t: &Value, agent: Option<&Value>, out: &mut Vec<LocalSession>| {
        let Some(handle) = t.get("handle").and_then(Value::as_str) else { return };
        if !seen.insert(handle.to_string()) {
            return;
        }
        let status = agent.and_then(|a| a.get("state")).and_then(Value::as_str).map_or("unknown", map_state);
        let name = agent.and_then(|a| opt_text(a, "agent", 80)).or_else(|| opt_text(t, "agentIdentity", 80));
        let title = agent.and_then(|a| opt_text(a, "title", 200)).or_else(|| opt_text(t, "title", 200));
        let repo = agent.and_then(|a| opt_text(a, "repo", 64)).unwrap_or_default();
        out.push(LocalSession {
            id: local_id(handle),
            source: ID.into(),
            workspace: LOCAL_HOST.into(),
            herdr_session: None,
            pane_id: handle.to_string(),
            workspace_id: repo,
            tab_id: opt_text(t, "tabId", 64).filter(|s| s.len() <= 64).unwrap_or_default(),
            agent: name,
            title,
            status: status.into(),
            cwd: opt_text(t, "worktreePath", 1000),
            focused: false,
        });
    };
    for a in agents {
        if a.get("kind").and_then(Value::as_str) != Some("terminal") || !local(a, "hostId") {
            continue;
        }
        let Some(key) = a.get("paneKey").and_then(Value::as_str) else { continue };
        if let Some(t) = terms.iter().filter(usable).find(|t| pane_key(t).as_deref() == Some(key)) {
            push(t, Some(a), &mut out);
        }
    }
    for t in terms.iter().filter(usable) {
        if t.get("agentIdentity").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()) {
            push(t, None, &mut out);
        }
    }
    out.truncate(MAX_IMPORTED);
    out
}

/// `terminal read --screen` result → the text, last `lines` lines. `draft` (text typed into
/// Orca's composer but not sent) is never part of it.
pub fn screen_text(result: &Value, lines: u32) -> String {
    let tail = result.pointer("/terminal/tail").and_then(Value::as_array).cloned().unwrap_or_default();
    let rows: Vec<String> = tail
        .iter()
        .filter_map(Value::as_str)
        .map(|l| l.chars().map(|c| if c.is_control() && c != '\t' { ' ' } else { c }).collect::<String>().trim_end().to_string())
        .collect();
    let skip = rows.len().saturating_sub(lines as usize);
    rows[skip..].join("\n")
}

// ---- the CLI ---------------------------------------------------------------------------------

/// Where to look for the `orca` CLI.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OrcaEnv {
    /// `orcaPath` from `config.json` (wins)
    pub configured: Option<PathBuf>,
    pub path_var: Option<std::ffi::OsString>,
    pub home: Option<PathBuf>,
    /// `ORCA_USER_DATA_PATH` (where the app keeps `cli/bin/orca`)
    pub user_data: Option<PathBuf>,
}

impl OrcaEnv {
    pub fn from_process(configured: Option<&str>) -> Self {
        Self {
            configured: configured.map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from),
            path_var: std::env::var_os("PATH"),
            home: std::env::var_os("HOME").map(PathBuf::from),
            user_data: std::env::var_os("ORCA_USER_DATA_PATH").map(PathBuf::from),
        }
    }

    /// candidate executables, in order
    pub fn candidates(&self) -> Vec<PathBuf> {
        let mut out = Vec::new();
        if let Some(c) = &self.configured {
            out.push(c.clone());
            return out;
        }
        if let Some(p) = &self.path_var {
            out.extend(std::env::split_paths(p).map(|d| d.join("orca")));
        }
        if let Some(u) = &self.user_data {
            out.push(u.join("cli/bin/orca"));
        }
        if let Some(h) = &self.home {
            out.push(h.join(".orca/cli/bin/orca"));
        }
        out
    }

    /// the first candidate that is an executable file
    pub fn locate(&self) -> Option<PathBuf> {
        self.candidates().into_iter().find(|p| is_executable(p))
    }
}

fn is_executable(p: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(p) else { return false };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    true
}

pub fn not_found_message() -> String {
    "Orca was not found on this computer (looked for the orca CLI on PATH and in ~/.orca/cli/bin; set orcaPath in config.json)".into()
}

/// Run one read-only `orca … --json` command and return its `result` (Orca's envelope is
/// `{ok, result}` or `{ok: false, error: {code, message}}`).
pub async fn call(program: &Path, args: &[&str]) -> Result<Value, String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).arg("--json").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start the orca CLI: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("The orca CLI has no output")?;
    let run = async {
        let mut buf = Vec::new();
        // read one byte past the cap to tell "exactly the cap" from "more"
        (&mut stdout).take(MAX_OUTPUT as u64 + 1).read_to_end(&mut buf).await.map_err(|e| format!("Reading the orca CLI failed: {e}"))?;
        if buf.len() > MAX_OUTPUT {
            return Err("The orca CLI printed too much; the answer was ignored".to_string());
        }
        let status = child.wait().await.map_err(|e| format!("The orca CLI failed: {e}"))?;
        Ok::<_, String>((buf, status))
    };
    let (buf, status) = match tokio::time::timeout(CALL_TIMEOUT, run).await {
        Ok(r) => r?,
        Err(_) => return Err("The orca CLI did not answer in time".into()),
    };
    let v: Value = match serde_json::from_slice(&buf) {
        Ok(v) => v,
        Err(_) if !status.success() => return Err(format!("The orca CLI failed ({status})")),
        Err(_) => return Err("The orca CLI answered with something that is not JSON".into()),
    };
    if v.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(v.get("result").cloned().unwrap_or(Value::Null));
    }
    let err = v.get("error").cloned().unwrap_or(Value::Null);
    let message = opt_text(&err, "message", 300).or_else(|| opt_text(&err, "code", 80)).unwrap_or_else(|| "The orca CLI reported an error".into());
    Err(match err.get("code").and_then(Value::as_str) {
        Some("runtime_unavailable") => "Orca is not running (start the Orca app)".into(),
        Some("terminal_handle_stale") => "The Orca terminal is gone".into(),
        _ => format!("Orca: {message}"),
    })
}

/// What `orca status` says.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Status {
    pub reachable: bool,
    pub version: Option<String>,
    /// why Orca does not answer, for people
    pub error: Option<String>,
}

pub fn parse_status(result: &Value) -> Status {
    let runtime = result.get("runtime").cloned().unwrap_or(Value::Null);
    let reachable = runtime.get("reachable").and_then(Value::as_bool) == Some(true);
    let version = opt_text(&runtime, "appVersion", 40).filter(|v| v.chars().all(|c| c.is_ascii_alphanumeric() || ".-+".contains(c)));
    let error = (!reachable).then(|| match runtime.get("state").and_then(Value::as_str) {
        Some("not_running") | None => "Orca is not running (start the Orca app)".to_string(),
        Some(state) => format!("Orca is not ready ({})", clean(state, 40)),
    });
    Status { reachable, version, error }
}

// ---- the adapter -----------------------------------------------------------------------------

/// Orca as an [`ExternalWorkspace`]: `orca status` probe, `agent list` + `terminal list` import,
/// `terminal read --screen` reads. No export yet (PLQ-545) and no live view.
pub struct OrcaWorkspace {
    env: OrcaEnv,
    program: Option<PathBuf>,
    status: Status,
    probed_at: Option<Instant>,
}

impl OrcaWorkspace {
    pub fn new(env: OrcaEnv) -> Self {
        Self { env, program: None, status: Status::default(), probed_at: None }
    }

    /// what the last probe found
    pub fn status(&self) -> &Status {
        &self.status
    }

    pub fn version(&self) -> Option<String> {
        self.status.version.clone()
    }
}

impl ExternalWorkspace for OrcaWorkspace {
    fn id(&self) -> &'static str {
        ID
    }

    async fn probe(&mut self) -> Probe {
        let program = self.env.locate();
        let changed = program != self.program;
        self.program = program;
        let Some(program) = self.program.clone() else {
            self.status = Status { reachable: false, version: None, error: Some(not_found_message()) };
            return Probe { found: false, error: self.status.error.clone() };
        };
        if changed || !self.status.reachable || self.probed_at.is_none_or(|t| t.elapsed() >= PROBE_EVERY) {
            self.status = match call(&program, &["status"]).await {
                Ok(r) => parse_status(&r),
                Err(e) => Status { reachable: false, version: None, error: Some(e) },
            };
            self.probed_at = Some(Instant::now());
        }
        Probe { found: true, error: self.status.error.clone() }
    }

    async fn list(&mut self) -> ImportSnapshot {
        let Some(program) = self.program.clone().filter(|_| self.status.reachable) else {
            return ImportSnapshot { available: false, sessions: Vec::new(), error: self.status.error.clone().or_else(|| Some(not_found_message())) };
        };
        let agents = call(&program, &["agent", "list"]).await;
        let terminals = call(&program, &["terminal", "list"]).await;
        match (agents, terminals) {
            (Ok(a), Ok(t)) => ImportSnapshot { available: true, sessions: map_sessions(&a, &t), error: None },
            (Err(e), _) | (_, Err(e)) => {
                // Orca went away between two probes: look again next pass
                self.status.reachable = false;
                self.status.error = Some(e.clone());
                ImportSnapshot { available: false, sessions: Vec::new(), error: Some(e) }
            }
        }
    }

    fn can_export(&self) -> bool {
        false
    }

    async fn export(&mut self, _sessions: &[ExportCandidate]) -> Result<usize, String> {
        Ok(0)
    }

    fn exported_count(&self) -> usize {
        0
    }

    async fn read(&self, id: &str, lines: Option<u32>) -> Result<String, String> {
        let handle = parse_local_id(id).ok_or_else(|| check_message(CheckError::BadId))?;
        let program = self.program.clone().or_else(|| self.env.locate()).ok_or_else(not_found_message)?;
        let lines = lines.unwrap_or(200).clamp(1, MAX_READ_LINES);
        let r = call(&program, &["terminal", "read", "--terminal", handle, "--screen"]).await?;
        Ok(screen_text(&r, lines))
    }
}

pub fn check_message(e: CheckError) -> String {
    match e {
        CheckError::ImportOff => "Showing Orca sessions is turned off on this device",
        CheckError::BadId => "Invalid Orca session id",
        CheckError::Gone => "No such Orca session (it may have ended)",
    }
    .into()
}

/// Recent text of an imported Orca session (the server's `local.read`): only while the import is
/// on and only for a terminal the last import found.
pub async fn read(hub: &ImportHub, env: OrcaEnv, id: &str, lines: Option<u32>) -> Result<String, String> {
    hub.check(id, |i| parse_local_id(i).is_some()).map_err(check_message)?;
    OrcaWorkspace::new(env).read(id, lines).await
}

/// Effective settings: `runner.json` (server) OR `config.json` (local).
pub fn effective_settings(paths: &crate::paths::Paths, cfg: &crate::config::Config) -> IntegrationSettings {
    crate::runner::RunnerConfig::load(paths).orca.or(cfg.orca)
}

/// Background loop of the daemon: an import pass every 5 s while the import is on. Nothing runs
/// (no process is started) while it is off.
pub async fn run(d: Arc<crate::daemon::Daemon>) {
    let mut stop = d.shutdown_signal();
    let mut wake = d.orca.wake_signal();
    let mut orca = OrcaWorkspace::new(OrcaEnv::from_process(d.cfg.orca_path.as_deref()));
    loop {
        // export is PLQ-545: only the import runs, whatever the stored switch says
        let settings = IntegrationSettings { export: false, import: d.orca.settings().import };
        if settings.any() {
            let out = super::pass(&mut orca, settings, Vec::new).await;
            d.orca.record(out.snapshot, orca.version(), out.error);
        }
        tokio::select! {
            _ = tokio::time::sleep(TICK) => {}
            _ = wake.changed() => {}
            _ = stop.changed() => if *stop.borrow() { break },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ids_and_handles_are_checked_before_they_reach_an_argv() {
        assert_eq!(local_id("term_ab-12"), "orca:local:term_ab-12");
        assert_eq!(parse_local_id("orca:local:term_ab-12"), Some("term_ab-12"));
        for bad in
            ["orca:local:--screen", "orca:local:term_", "orca:local:term_a b", "orca:ssh:term_a", "herdr:local:term_a", "orca:local:term_a;rm", "orca:local:x"]
        {
            assert_eq!(parse_local_id(bad), None, "{bad}");
        }
        assert!(!valid_handle(&format!("term_{}", "a".repeat(64))));
    }

    #[test]
    fn states_map_to_local_session_statuses() {
        assert_eq!(map_state("working"), "working");
        assert_eq!(map_state("blocked"), "blocked");
        assert_eq!(map_state("waiting"), "idle");
        assert_eq!(map_state("done"), "done");
        assert_eq!(map_state("sleeping"), "unknown");
    }

    #[test]
    fn agents_join_their_terminals_and_the_rest_is_left_out() {
        let agents = json!({"agents": [
            {"kind": "terminal", "agent": "claude", "state": "blocked", "hostId": "local", "paneKey": "tab1:leaf1", "title": "Fix\u{1b}[31m login", "repo": "shop"},
            {"kind": "chat", "agent": "codex", "state": "working", "hostId": "local", "paneKey": "tabX:leafX"},
            {"kind": "terminal", "agent": "claude", "state": "working", "hostId": "ssh-box", "paneKey": "tab2:leaf2"},
            {"kind": "terminal", "agent": "claude", "state": "working", "hostId": "local", "paneKey": "tab9:leaf9"},
        ]});
        let terminals = json!({"terminals": [
            {"handle": "term_1", "tabId": "tab1", "leafId": "leaf1", "worktreePath": "/repo/shop", "executionHostId": "local", "title": "shell"},
            {"handle": "term_2", "tabId": "tab2", "leafId": "leaf2", "executionHostId": "ssh-box", "agentIdentity": "claude"},
            {"handle": "term_3", "tabId": "tab3", "leafId": "leaf3", "executionHostId": "local", "agentIdentity": "codex", "title": "codex"},
            {"handle": "term_4", "tabId": "tab4", "leafId": "leaf4", "executionHostId": "local", "title": "plain shell"},
            {"handle": "--evil", "tabId": "tab5", "leafId": "leaf5", "executionHostId": "local", "agentIdentity": "claude"},
            {"handle": "term_6", "tabId": "tab6", "leafId": "leaf6", "orphaned": true, "agentIdentity": "claude"},
        ]});
        let s = map_sessions(&agents, &terminals);
        let ids: Vec<&str> = s.iter().map(|x| x.id.as_str()).collect();
        assert_eq!(ids, vec!["orca:local:term_1", "orca:local:term_3"]);
        assert_eq!(s[0].status, "blocked");
        assert_eq!(s[0].title.as_deref(), Some("Fix [31m login"));
        assert_eq!(s[0].cwd.as_deref(), Some("/repo/shop"));
        assert_eq!(s[0].workspace_id, "shop");
        assert_eq!(s[0].workspace, "local");
        assert_eq!(s[0].herdr_session, None);
        assert_eq!((s[1].status.as_str(), s[1].agent.as_deref()), ("unknown", Some("codex")));
        assert!(map_sessions(&json!({}), &json!({"terminals": "nope"})).is_empty());
    }

    #[test]
    fn the_screen_is_the_tail_without_the_draft() {
        let r = json!({"terminal": {"tail": ["one", "two\u{7}", "three   ", 4], "draft": "not sent yet"}});
        assert_eq!(screen_text(&r, 400), "one\ntwo\nthree");
        assert_eq!(screen_text(&r, 2), "two\nthree");
        assert_eq!(screen_text(&json!({}), 10), "");
    }

    #[test]
    fn status_says_why_orca_does_not_answer() {
        let up = parse_status(&json!({"runtime": {"reachable": true, "state": "ready", "appVersion": "1.4.269"}}));
        assert_eq!(up, Status { reachable: true, version: Some("1.4.269".into()), error: None });
        let down = parse_status(&json!({"runtime": {"reachable": false, "state": "not_running"}}));
        assert_eq!(down.error.as_deref(), Some("Orca is not running (start the Orca app)"));
        let odd = parse_status(&json!({"runtime": {"reachable": false, "state": "starting", "appVersion": "1.0 $(x)"}}));
        assert_eq!((odd.version, odd.error.as_deref()), (None, Some("Orca is not ready (starting)")));
    }

    #[test]
    fn the_configured_path_wins_and_is_the_only_candidate() {
        let env = OrcaEnv { configured: Some("/opt/orca".into()), path_var: Some("/usr/bin".into()), home: Some("/home/u".into()), user_data: None };
        assert_eq!(env.candidates(), vec![PathBuf::from("/opt/orca")]);
        let env = OrcaEnv { configured: None, path_var: Some("/a:/b".into()), home: Some("/home/u".into()), user_data: Some("/data".into()) };
        assert_eq!(
            env.candidates(),
            vec![PathBuf::from("/a/orca"), PathBuf::from("/b/orca"), PathBuf::from("/data/cli/bin/orca"), PathBuf::from("/home/u/.orca/cli/bin/orca")]
        );
        assert_eq!(OrcaEnv::default().locate(), None);
    }
}
