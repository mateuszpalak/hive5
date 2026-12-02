//! Orca integration (docs/HIVE5-CORE.md §17.9, PLQ-544, PLQ-545, D54): the second
//! [`ExternalWorkspace`] adapter.
//!
//! Orca (<https://github.com/stablyai/orca>, MIT) is a desktop "IDE for agents" with a headless
//! runtime. Its local socket protocol is undocumented, so the adapter talks to the `orca` CLI and
//! only ever runs these commands:
//!
//! - `orca status --json`: is the runtime reachable, which version (the probe);
//! - `orca agent list --json` and `orca terminal list --json`: the agents and the terminals they
//!   run in (the import);
//! - `orca terminal read --terminal <handle> --screen --json`: what one terminal shows (the
//!   preview, and the polled live view in [`super::orca_live`]);
//! - `orca worktree list --json` and `orca terminal create --worktree=path:<worktree>
//!   --title=<title> --command=<attach line> --json`: a Hive5 session shown in Orca (the export),
//!   recognised again after a restart by its title (`Hive5: <name> [<session id>]`);
//! - `orca terminal send --terminal <handle> --text=<keys> --json`: what a person typed in the
//!   live view (D38; never anything Hive5 makes up);
//! - the handoff of a Hive5 task (PLQ-546, [`super::orca_handoff`]): `orca repo list`, `orca agent
//!   installed`, `orca worktree create … --agent … --prompt …`, `orca agent list --worktree …` and
//!   `orca agent read`, each only when a person asked for it (or for its result).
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

use std::collections::{HashMap, HashSet};

use super::{Capabilities, CheckError, ExportCandidate, ExternalWorkspace, ImportHub, ImportSnapshot, IntegrationSettings, LocalSession, Probe};
use crate::herdr::AttachCommand;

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
/// label a Hive5 session carries to stay out of Orca (`hive.orca=off`)
pub const LABEL_NO_EXPORT: &str = "hive.orca";
/// the start of an exported terminal's title (`Hive5: <name> [<session id>]`)
const EXPORT_TITLE_PREFIX: &str = "Hive5: ";
/// a session outside every Orca worktree is looked at again after this long (not every pass)
const OUTSIDE_RECHECK: Duration = Duration::from_secs(60);
const MAX_SESSION_ID: usize = 100;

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
pub(crate) fn clean(s: &str, max: usize) -> String {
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
            // our own exported terminals are Hive5 sessions, not Orca's agents
            && t.get("title").and_then(Value::as_str).and_then(exported_session).is_none()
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

// ---- export (Hive5 → Orca) -------------------------------------------------------------------

/// Sessions to export: alive, not opted out (`hive.orca=off`).
pub fn candidates(sessions: &[crate::types::CoreSession]) -> Vec<ExportCandidate> {
    super::candidates(sessions, LABEL_NO_EXPORT)
}

/// A Hive5 session id that may go into a title and an attach line (`s_<uuid>`; letters, digits,
/// `-`, `_`).
pub fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_SESSION_ID && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The title of the Orca terminal that shows a Hive5 session; it is how the export recognises its
/// terminals after a restart (Orca keeps a custom title over the program's own).
pub fn export_title(name: &str, session_id: &str) -> String {
    format!("{EXPORT_TITLE_PREFIX}{} [{session_id}]", clean(name, 40))
}

/// The Hive5 session an exported terminal's title names (`Hive5: <name> [<id>]`), if any.
pub fn exported_session(title: &str) -> Option<&str> {
    let inner = title.strip_prefix(EXPORT_TITLE_PREFIX)?.strip_suffix(']')?;
    let id = &inner[inner.rfind('[')? + 1..];
    valid_session_id(id).then_some(id)
}

/// POSIX single quotes (sh, bash, zsh and fish read `'\''` as one quote).
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// The line Orca types into the terminal's login shell (`--command` is typed, not executed):
/// `exec` so the tab ends with the session, the daemon's state dir and socket as flags (the
/// shell's environment is Orca's, not the daemon's).
pub fn attach_line(cmd: &AttachCommand, session_id: &str) -> String {
    format!(
        "exec {} --state-dir {} --socket {} attach {} --control",
        sh_quote(&cmd.exe.to_string_lossy()),
        sh_quote(&cmd.state_dir.to_string_lossy()),
        sh_quote(&cmd.socket.to_string_lossy()),
        sh_quote(session_id)
    )
}

/// `worktree list` result → the paths of this computer's worktrees a terminal can open in.
pub fn worktree_paths(result: &Value) -> Vec<String> {
    let empty = Vec::new();
    result
        .get("worktrees")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .filter(|w| w.get("hostId").and_then(Value::as_str).is_none_or(|h| h == LOCAL_HOST))
        .filter(|w| w.get("isArchived").and_then(Value::as_bool) != Some(true) && w.get("isBare").and_then(Value::as_bool) != Some(true))
        .filter_map(|w| w.get("path").and_then(Value::as_str))
        .filter(|p| p.len() <= 1000 && Path::new(p).is_absolute() && !p.chars().any(char::is_control))
        .map(str::to_string)
        .collect()
}

/// The Orca worktree a folder belongs to (the deepest one that contains it). Orca opens a
/// terminal only in a worktree it knows, so a session elsewhere is not exported.
pub fn worktree_for<'a>(worktrees: &'a [String], cwd: &str) -> Option<&'a str> {
    let cwd = Path::new(cwd);
    worktrees.iter().filter(|w| cwd.starts_with(Path::new(w.as_str()))).max_by_key(|w| w.len()).map(String::as_str)
}

/// Opens Orca terminals for Hive5 sessions. A session is exported once per daemon lifetime:
/// closing its terminal in Orca is respected (no reopening). After a daemon restart, terminals
/// whose title names a live Hive5 session count as exported (no duplicates).
#[derive(Debug, Default)]
pub struct Exporter {
    exported: HashSet<String>,
    /// sessions outside every Orca worktree, and when that was found
    outside: HashMap<String, Instant>,
}

impl Exporter {
    pub fn exported_count(&self) -> usize {
        self.exported.len()
    }

    /// sessions that are not exported because no Orca worktree contains their folder
    pub fn outside_count(&self) -> usize {
        self.outside.len()
    }

    /// One pass; returns how many terminals were opened.
    pub async fn sync(&mut self, program: &Path, sessions: &[ExportCandidate], cmd: &AttachCommand) -> Result<usize, String> {
        let alive: HashSet<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        self.exported.retain(|id| alive.contains(id.as_str()));
        self.outside.retain(|id, _| alive.contains(id.as_str()));
        let due: Vec<&ExportCandidate> = sessions
            .iter()
            .filter(|s| valid_session_id(&s.id) && !self.exported.contains(&s.id))
            .filter(|s| self.outside.get(&s.id).is_none_or(|at| at.elapsed() >= OUTSIDE_RECHECK))
            .collect();
        if due.is_empty() {
            return Ok(0);
        }
        // terminals that already show a Hive5 session (after a daemon restart)
        let terminals = call(program, &["terminal", "list"]).await?;
        for t in terminals.get("terminals").and_then(Value::as_array).into_iter().flatten() {
            if t.get("executionHostId").and_then(Value::as_str).is_some_and(|h| h != LOCAL_HOST) {
                continue;
            }
            if let Some(id) = t.get("title").and_then(Value::as_str).and_then(exported_session) {
                if alive.contains(id) {
                    self.exported.insert(id.to_string());
                }
            }
        }
        if due.iter().all(|s| self.exported.contains(&s.id)) {
            return Ok(0);
        }
        let worktrees = worktree_paths(&call(program, &["worktree", "list"]).await?);
        let mut opened = 0;
        for s in due {
            if self.exported.contains(&s.id) {
                continue;
            }
            let Some(worktree) = worktree_for(&worktrees, &s.cwd) else {
                self.outside.insert(s.id.clone(), Instant::now());
                continue;
            };
            self.outside.remove(&s.id);
            let args = [
                "terminal".to_string(),
                "create".to_string(),
                format!("--worktree=path:{worktree}"),
                format!("--title={}", export_title(&s.name, &s.id)),
                format!("--command={}", attach_line(cmd, &s.id)),
            ];
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            call(program, &args).await?;
            self.exported.insert(s.id.clone());
            opened += 1;
        }
        Ok(opened)
    }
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
    call_with(program, args, CALL_TIMEOUT).await
}

/// [`call`] with its own timeout (creating a worktree and starting an agent takes longer than a
/// read, PLQ-546).
pub async fn call_with(program: &Path, args: &[&str], timeout: Duration) -> Result<Value, String> {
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
    let (buf, status) = match tokio::time::timeout(timeout, run).await {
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
/// `terminal read --screen` reads, `terminal create` export (PLQ-545) and a polled live view
/// ([`super::orca_live`]).
pub struct OrcaWorkspace {
    env: OrcaEnv,
    program: Option<PathBuf>,
    status: Status,
    probed_at: Option<Instant>,
    /// how an exported terminal reaches the daemon (None: no export)
    cmd: Option<AttachCommand>,
    exporter: Exporter,
}

impl OrcaWorkspace {
    pub fn new(env: OrcaEnv) -> Self {
        Self { env, program: None, status: Status::default(), probed_at: None, cmd: None, exporter: Exporter::default() }
    }

    /// Export Hive5 sessions with this attach command (the daemon's own executable and socket).
    pub fn with_export(mut self, cmd: AttachCommand) -> Self {
        self.cmd = Some(cmd);
        self
    }

    /// sessions not exported because no Orca worktree contains their folder
    pub fn outside_count(&self) -> usize {
        self.exporter.outside_count()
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

    fn capabilities(&self) -> Capabilities {
        Capabilities { live: true, handoff: true }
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

    /// Orca answers and there is an attach command; not on Windows, where Orca's shell is not a
    /// POSIX one and the attach line would need other quoting.
    fn can_export(&self) -> bool {
        cfg!(unix) && self.cmd.is_some() && self.program.is_some() && self.status.reachable
    }

    async fn export(&mut self, sessions: &[ExportCandidate]) -> Result<usize, String> {
        let (Some(program), Some(cmd)) = (self.program.clone(), self.cmd.clone()) else { return Ok(0) };
        self.exporter.sync(&program, sessions, &cmd).await
    }

    fn exported_count(&self) -> usize {
        self.exporter.exported_count()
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

/// Background loop of the daemon: a pass every 5 s while the import or the export is on (import:
/// Orca's agents; export: Hive5 sessions as Orca terminals). Nothing runs (no process is started)
/// while both are off.
pub async fn run(d: Arc<crate::daemon::Daemon>) {
    let mut stop = d.shutdown_signal();
    let mut wake = d.orca.wake_signal();
    let cmd = AttachCommand { exe: d.self_exe.clone(), socket: d.paths.socket.clone(), state_dir: d.paths.state.clone() };
    let mut orca = OrcaWorkspace::new(OrcaEnv::from_process(d.cfg.orca_path.as_deref())).with_export(cmd);
    loop {
        let settings = d.orca.settings();
        if settings.any() {
            let out = super::pass(&mut orca, settings, || candidates(&d.list(None, None, None, false))).await;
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
    fn export_titles_name_the_session_and_are_recognised() {
        let title = export_title("Fix\u{1b}[31m the [login]", "s_0b7e-11");
        assert_eq!(title, "Hive5: Fix [31m the [login] [s_0b7e-11]");
        assert_eq!(exported_session(&title), Some("s_0b7e-11"));
        for other in ["Hive5: x [s 1]", "Hive5: x [s_1", "Fix [s_1]", "Hive5: [;rm]", "Hive5: x []"] {
            assert_eq!(exported_session(other), None, "{other}");
        }
        assert!(!valid_session_id(&"a".repeat(101)));
    }

    #[test]
    fn the_attach_line_quotes_every_path() {
        let cmd = AttachCommand { exe: "/Applications/Hive 5.app/hive5-core".into(), socket: "/tmp/a'b.sock".into(), state_dir: "/st".into() };
        assert_eq!(
            attach_line(&cmd, "s_1"),
            "exec '/Applications/Hive 5.app/hive5-core' --state-dir '/st' --socket '/tmp/a'\\''b.sock' attach 's_1' --control"
        );
    }

    #[test]
    fn a_folder_exports_into_the_deepest_worktree_that_contains_it() {
        let wts = worktree_paths(&json!({"worktrees": [
            {"path": "/r/shop", "hostId": "local"},
            {"path": "/r/shop/.worktrees/fix", "hostId": "local"},
            {"path": "/r/old", "isArchived": true},
            {"path": "/r/remote", "hostId": "ssh-box"},
            {"path": "relative"},
            {"path": "/r/bare", "isBare": true},
        ]}));
        assert_eq!(wts, vec!["/r/shop", "/r/shop/.worktrees/fix"]);
        assert_eq!(worktree_for(&wts, "/r/shop/src"), Some("/r/shop"));
        assert_eq!(worktree_for(&wts, "/r/shop/.worktrees/fix/a"), Some("/r/shop/.worktrees/fix"));
        assert_eq!(worktree_for(&wts, "/r/shop-other"), None, "a sibling with the same prefix is not inside");
        assert_eq!(worktree_for(&wts, "/r/old"), None);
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
