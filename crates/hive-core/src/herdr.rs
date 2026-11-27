//! herdr integration (docs/HIVE-CORE.md §17), opt-in per device, both directions:
//!
//! - **export**: every live Hive5 Core session gets a tab in a „Hive5" workspace of the user's
//!   herdr server. The tab runs `hive-core attach <id> --control`, which shows the live terminal
//!   (agent: transcript + typed messages / approvals) and reports the session's state to herdr
//!   with `herdr pane report-agent` (herdr's documented integration for third-party agents).
//! - **import**: herdr's agent panes (`agent.list` on each running herdr session socket) are
//!   collected as *local sessions*; the runner reports them to the Hive5 server, which lists them
//!   read-only. `herdr.read` returns a pane's recent text (`pane.read`).
//!
//! herdr speaks newline-delimited JSON on a unix socket (`~/.config/herdr/herdr.sock`, named
//! sessions in `sessions/<name>/herdr.sock`); requests are `{id, method, params}`, answers
//! `{id, result}` / `{id, error: {code, message}}`. Nothing here runs when both directions are
//! off, and an absent herdr only means "no sessions".

use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::watch;

use crate::types::{CoreSession, Lifecycle, SessionKind};

/// `--source` of our `pane report-agent` calls; panes holding it are our own exports.
pub const SOURCE: &str = "hive5";
/// agent name herdr shows for exported sessions
pub const AGENT_LABEL: &str = "Hive5";
/// herdr workspace that holds exported sessions
pub const WORKSPACE_LABEL: &str = "Hive5";
/// label opting a single session out of the export
pub const LABEL_NO_EXPORT: &str = "hive.herdr";

const CALL_TIMEOUT: Duration = Duration::from_secs(3);
const TICK: Duration = Duration::from_secs(2);
const MAX_IMPORTED: usize = 200;
const MAX_READ_LINES: u32 = 400;

/// Which directions are on. Stored in `runner.json` (`herdr`, pushed by the server's
/// `device.settings`) and/or `config.json` (`herdr`, local override); either one enables.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HerdrSettings {
    /// show Hive5 sessions in herdr („Pokaż sesje w herdr")
    pub export: bool,
    /// show herdr sessions in Hive5 („Pokaż sesje z herdr")
    pub import: bool,
}

impl HerdrSettings {
    pub fn any(self) -> bool {
        self.export || self.import
    }

    pub fn or(self, other: Self) -> Self {
        Self { export: self.export || other.export, import: self.import || other.import }
    }
}

// ---- discovery ------------------------------------------------------------------------------------

/// The environment discovery depends on (tests pass their own).
#[derive(Debug, Clone, Default)]
pub struct HerdrEnv {
    pub socket_path: Option<PathBuf>,
    pub xdg_config_home: Option<PathBuf>,
    pub home: Option<PathBuf>,
}

impl HerdrEnv {
    pub fn from_process() -> Self {
        let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
        Self { socket_path: var("HERDR_SOCKET_PATH"), xdg_config_home: var("XDG_CONFIG_HOME"), home: var("HOME") }
    }

    /// herdr's config dir (same rule as herdr's `config_dir()` on unix).
    pub fn config_dir(&self) -> Option<PathBuf> {
        if let Some(x) = &self.xdg_config_home {
            return Some(x.join("herdr"));
        }
        self.home.as_ref().map(|h| h.join(".config").join("herdr"))
    }
}

/// One herdr server (the default one or a named session).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HerdrEndpoint {
    pub name: String,
    pub socket: PathBuf,
    pub default: bool,
}

/// herdr sockets present on disk: `HERDR_SOCKET_PATH`, the default session, named sessions.
/// A present socket file does not mean the server runs (a stale one simply fails to connect).
pub fn discover(env: &HerdrEnv) -> Vec<HerdrEndpoint> {
    let mut out: Vec<HerdrEndpoint> = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |out: &mut Vec<HerdrEndpoint>, name: String, socket: PathBuf, default: bool| {
        if seen.insert(socket.clone()) {
            out.push(HerdrEndpoint { name, socket, default });
        }
    };
    if let Some(p) = &env.socket_path {
        if p.exists() {
            push(&mut out, "default".into(), p.clone(), true);
        }
    }
    if let Some(dir) = env.config_dir() {
        let sock = dir.join("herdr.sock");
        if sock.exists() {
            push(&mut out, "default".into(), sock, true);
        }
        if let Ok(entries) = std::fs::read_dir(dir.join("sessions")) {
            let mut named: Vec<(String, PathBuf)> = entries
                .flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    let sock = e.path().join("herdr.sock");
                    (valid_session_name(&name) && sock.exists()).then_some((name, sock))
                })
                .collect();
            named.sort();
            for (name, sock) in named {
                push(&mut out, name, sock, false);
            }
        }
    }
    out
}

fn valid_session_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') && name != "." && name != ".."
}

// ---- client -----------------------------------------------------------------------------------------

/// A herdr API endpoint (the real socket or a test fake).
pub trait HerdrApi: Send + Sync {
    fn call(&self, method: &str, params: Value) -> impl Future<Output = Result<Value, String>> + Send;
}

/// herdr's NDJSON socket. One connection per call (herdr serves many short connections; event
/// subscriptions are not used, polling keeps the daemon simple and stateless towards herdr).
pub struct SocketApi {
    pub socket: PathBuf,
    pub timeout: Duration,
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

impl SocketApi {
    pub fn new(socket: impl Into<PathBuf>) -> Self {
        Self { socket: socket.into(), timeout: CALL_TIMEOUT }
    }
}

impl HerdrApi for SocketApi {
    #[allow(clippy::manual_async_fn)]
    fn call(&self, method: &str, params: Value) -> impl Future<Output = Result<Value, String>> + Send {
        let socket = self.socket.clone();
        let timeout = self.timeout;
        let method = method.to_string();
        async move {
            match tokio::time::timeout(timeout, call_socket(&socket, &method, params)).await {
                Ok(r) => r,
                Err(_) => Err(format!("herdr nie odpowiedział na {method}")),
            }
        }
    }
}

#[cfg(unix)]
async fn call_socket(socket: &Path, method: &str, params: Value) -> Result<Value, String> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let stream = tokio::net::UnixStream::connect(socket).await.map_err(|e| format!("herdr niedostępny ({}): {e}", socket.display()))?;
    let (r, mut w) = stream.into_split();
    let id = format!("hive_{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
    let mut line = json!({"id": id, "method": method, "params": params}).to_string();
    line.push('\n');
    w.write_all(line.as_bytes()).await.map_err(|e| e.to_string())?;
    w.flush().await.map_err(|e| e.to_string())?;
    let mut lines = BufReader::new(r).lines();
    loop {
        let Some(l) = lines.next_line().await.map_err(|e| e.to_string())? else {
            return Err(format!("herdr zamknął połączenie ({method})"));
        };
        if l.len() > 8 * 1024 * 1024 {
            return Err("za duża odpowiedź herdr".into());
        }
        let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
        if v.get("id").and_then(Value::as_str) != Some(id.as_str()) {
            continue; // events or other ids
        }
        if let Some(e) = v.get("error") {
            let code = e.get("code").and_then(Value::as_str).unwrap_or("error");
            let msg = e.get("message").and_then(Value::as_str).unwrap_or("");
            return Err(format!("herdr {method}: {code}{}", if msg.is_empty() { String::new() } else { format!(" — {msg}") }));
        }
        return Ok(v.get("result").cloned().unwrap_or(Value::Null));
    }
}

#[cfg(not(unix))]
async fn call_socket(_socket: &Path, _method: &str, _params: Value) -> Result<Value, String> {
    Err("integracja z herdr działa na macOS i Linuksie".into())
}

// ---- import (herdr → Hive5) ---------------------------------------------------------------------------

/// A herdr agent pane, as reported to the Hive5 server (`LocalSession` in contracts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSession {
    /// `herdr:<herdr session>:<pane id>`
    pub id: String,
    pub source: String,
    pub herdr_session: String,
    pub pane_id: String,
    pub workspace_id: String,
    pub tab_id: String,
    /// agent herdr detected (claude, codex, pi …)
    pub agent: Option<String>,
    pub title: Option<String>,
    /// herdr's state: idle | working | blocked | done | unknown
    pub status: String,
    pub cwd: Option<String>,
    pub focused: bool,
}

pub fn local_id(session: &str, pane_id: &str) -> String {
    format!("herdr:{session}:{pane_id}")
}

/// `herdr:<session>:<pane>` → (session, pane). Pane ids contain `:` (`w1:p1`), session names never do.
pub fn parse_local_id(id: &str) -> Option<(&str, &str)> {
    let rest = id.strip_prefix("herdr:")?;
    let (session, pane) = rest.split_once(':')?;
    (valid_session_name(session) && !pane.is_empty()).then_some((session, pane))
}

fn opt_str(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(|s| crate::util::truncate_chars(s, 200))
}

/// `agent.list` result → local sessions (our own exported panes are left out).
pub fn map_agents(session: &str, result: &Value) -> Vec<LocalSession> {
    let agents = result.get("agents").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out = Vec::new();
    for a in agents {
        if a.pointer("/agent_session/source").and_then(Value::as_str) == Some(SOURCE) {
            continue;
        }
        let Some(pane_id) = opt_str(&a, "pane_id") else { continue };
        let status = match a.get("agent_status").and_then(Value::as_str).unwrap_or("unknown") {
            s @ ("idle" | "working" | "blocked" | "done") => s.to_string(),
            _ => "unknown".to_string(),
        };
        let title = opt_str(&a, "title").or_else(|| opt_str(&a, "terminal_title_stripped")).or_else(|| opt_str(&a, "label")).or_else(|| opt_str(&a, "name"));
        out.push(LocalSession {
            id: local_id(session, &pane_id),
            source: "herdr".into(),
            herdr_session: session.to_string(),
            workspace_id: opt_str(&a, "workspace_id").unwrap_or_default(),
            tab_id: opt_str(&a, "tab_id").unwrap_or_default(),
            agent: opt_str(&a, "display_agent").or_else(|| opt_str(&a, "agent")),
            title,
            status,
            cwd: opt_str(&a, "foreground_cwd").or_else(|| opt_str(&a, "cwd")),
            focused: a.get("focused").and_then(Value::as_bool).unwrap_or(false),
            pane_id,
        });
    }
    out
}

/// What the import found in one pass.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSnapshot {
    /// at least one herdr server answered
    pub available: bool,
    pub sessions: Vec<LocalSession>,
    pub error: Option<String>,
}

/// Collect agent panes of every reachable herdr session.
pub async fn import_all<A: HerdrApi>(endpoints: &[(HerdrEndpoint, A)]) -> ImportSnapshot {
    let mut snap = ImportSnapshot::default();
    let mut errors = Vec::new();
    for (ep, api) in endpoints {
        match api.call("agent.list", json!({})).await {
            Ok(r) => {
                snap.available = true;
                snap.sessions.extend(map_agents(&ep.name, &r));
            }
            Err(e) => errors.push(e),
        }
    }
    snap.sessions.truncate(MAX_IMPORTED);
    if !snap.available && !endpoints.is_empty() {
        snap.error = errors.into_iter().next();
    }
    snap
}

// ---- export (Hive5 → herdr) ----------------------------------------------------------------------------

/// A Hive5 Core session to show in herdr.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportCandidate {
    pub id: String,
    pub name: String,
    pub cwd: String,
}

/// Sessions to export: alive, not opted out (`hive.herdr=off`).
pub fn candidates(sessions: &[CoreSession]) -> Vec<ExportCandidate> {
    sessions
        .iter()
        .filter(|s| s.lifecycle != Lifecycle::Exited)
        .filter(|s| s.labels.get(LABEL_NO_EXPORT).map(String::as_str) != Some("off"))
        .map(|s| {
            let fallback = match s.kind {
                SessionKind::Agent => "Agent Hive5",
                SessionKind::Terminal => "Terminal Hive5",
            };
            let name = s.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| fallback.to_string());
            ExportCandidate { id: s.id.clone(), name: crate::util::truncate_chars(&name, 60), cwd: s.cwd.clone() }
        })
        .collect()
}

/// How a herdr pane reaches the daemon.
#[derive(Debug, Clone)]
pub struct AttachCommand {
    /// absolute path of hive-core
    pub exe: PathBuf,
    pub socket: PathBuf,
    pub state_dir: PathBuf,
}

impl AttachCommand {
    pub fn argv(&self, session_id: &str) -> Vec<String> {
        vec![self.exe.to_string_lossy().into_owned(), "attach".into(), session_id.to_string(), "--control".into()]
    }

    fn env(&self) -> Value {
        json!({
            "HIVE_CORE_SOCKET": self.socket.to_string_lossy(),
            "HIVE_CORE_STATE_DIR": self.state_dir.to_string_lossy(),
        })
    }
}

/// Opens herdr tabs for Hive5 sessions. A session is exported once per daemon lifetime: closing
/// its tab in herdr is respected (no reopening). After a daemon restart, panes still holding our
/// `agent_session` (source `hive5`, value = session id) count as exported.
#[derive(Debug, Default)]
pub struct Exporter {
    exported: HashSet<String>,
    workspace_id: Option<String>,
}

impl Exporter {
    pub fn exported_count(&self) -> usize {
        self.exported.len()
    }

    /// One pass; returns how many tabs were opened.
    pub async fn sync<A: HerdrApi>(&mut self, api: &A, sessions: &[ExportCandidate], cmd: &AttachCommand) -> Result<usize, String> {
        let alive: HashSet<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        self.exported.retain(|id| alive.contains(id.as_str()));
        let todo: Vec<&ExportCandidate> = sessions.iter().filter(|s| !self.exported.contains(&s.id)).collect();
        if todo.is_empty() {
            return Ok(0);
        }
        // panes that already show a Hive5 session (after a daemon restart, or opened by hand)
        let agents = api.call("agent.list", json!({})).await?;
        for a in agents.get("agents").and_then(Value::as_array).into_iter().flatten() {
            if a.pointer("/agent_session/source").and_then(Value::as_str) == Some(SOURCE) {
                if let Some(v) = a.pointer("/agent_session/value").and_then(Value::as_str) {
                    if alive.contains(v) {
                        self.exported.insert(v.to_string());
                    }
                }
            }
        }
        let mut opened = 0;
        for s in todo {
            if self.exported.contains(&s.id) {
                continue;
            }
            let (workspace_id, replace_tab) = self.workspace(api, &s.cwd).await?;
            let mut params = json!({
                "tab_label": s.name,
                "focus": false,
                "root": {"type": "pane", "label": s.name, "cwd": s.cwd, "command": cmd.argv(&s.id), "env": cmd.env()},
            });
            // a fresh workspace comes with a shell tab: replace it instead of leaving it around
            match replace_tab {
                Some(tab) => params["tab_id"] = json!(tab),
                None => params["workspace_id"] = json!(workspace_id),
            }
            match api.call("layout.apply", params).await {
                Ok(_) => {
                    self.exported.insert(s.id.clone());
                    opened += 1;
                }
                Err(e) if e.contains("not_found") => {
                    self.workspace_id = None; // the user closed the workspace: recreate next pass
                    return Err(e);
                }
                Err(e) => return Err(e),
            }
        }
        Ok(opened)
    }

    /// The „Hive5" workspace (found by label, else created). Returns `(id, tab to replace)`.
    async fn workspace<A: HerdrApi>(&mut self, api: &A, cwd: &str) -> Result<(String, Option<String>), String> {
        let list = api.call("workspace.list", json!({})).await?;
        let found = list
            .get("workspaces")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|w| {
                let id = w.get("workspace_id").and_then(Value::as_str);
                id.is_some() && (id == self.workspace_id.as_deref() || w.get("label").and_then(Value::as_str) == Some(WORKSPACE_LABEL))
            })
            .and_then(|w| w.get("workspace_id").and_then(Value::as_str).map(str::to_string));
        if let Some(id) = found {
            self.workspace_id = Some(id.clone());
            return Ok((id, None));
        }
        let created = api.call("workspace.create", json!({"label": WORKSPACE_LABEL, "cwd": cwd, "focus": false})).await?;
        let ws = created.get("workspace").cloned().unwrap_or(Value::Null);
        let id = ws.get("workspace_id").and_then(Value::as_str).ok_or("herdr nie zwrócił id workspace")?.to_string();
        let tab = ws.get("active_tab_id").and_then(Value::as_str).map(str::to_string);
        self.workspace_id = Some(id.clone());
        Ok((id, tab))
    }
}

// ---- state reporting from inside a herdr pane (`hive-core attach`) ---------------------------------------

/// herdr's reportable state for a Hive5 status (`done` is derived by herdr itself).
pub fn herdr_state(status: &str) -> &'static str {
    match status {
        "working" => "working",
        "blocked" => "blocked",
        _ => "idle",
    }
}

/// Reports a session's state to the herdr pane the process runs in (`HERDR_ENV=1`).
#[derive(Debug, Clone)]
pub struct Reporter {
    pub bin: PathBuf,
    pub pane_id: String,
    /// resume argv after a herdr restart (only when `hive-core` is on PATH: herdr requires a bare command)
    pub resume: bool,
}

impl Reporter {
    pub fn from_env() -> Option<Self> {
        let get = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        if get("HERDR_ENV").as_deref() != Some("1") {
            return None;
        }
        let bin = PathBuf::from(get("HERDR_BIN_PATH")?);
        let pane_id = get("HERDR_PANE_ID")?;
        Some(Self { bin, pane_id, resume: on_path("hive-core") })
    }

    /// argv (without the binary) of one state report
    pub fn report_args(&self, session_id: &str, status: &str, message: Option<&str>, seq: u64) -> Vec<String> {
        let mut a: Vec<String> = vec![
            "pane".into(),
            "report-agent".into(),
            self.pane_id.clone(),
            "--source".into(),
            SOURCE.into(),
            "--agent".into(),
            AGENT_LABEL.into(),
            "--state".into(),
            herdr_state(status).into(),
            "--seq".into(),
            seq.to_string(),
            "--agent-session-id".into(),
            session_id.into(),
        ];
        if let Some(m) = message.map(sanitize_message).filter(|m| !m.is_empty()) {
            a.push("--message".into());
            a.push(m);
        }
        if self.resume && resume_safe(session_id) {
            a.extend(["--".into(), "hive-core".into(), "attach".into(), session_id.into(), "--control".into()]);
        }
        a
    }

    pub fn release_args(&self, seq: u64) -> Vec<String> {
        vec![
            "pane".into(),
            "release-agent".into(),
            self.pane_id.clone(),
            "--source".into(),
            SOURCE.into(),
            "--agent".into(),
            AGENT_LABEL.into(),
            "--seq".into(),
            seq.to_string(),
        ]
    }

    /// Fire and forget (herdr must never slow the attach down).
    pub fn spawn(&self, args: Vec<String>) {
        let mut cmd = tokio::process::Command::new(&self.bin);
        cmd.args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        if let Ok(mut child) = cmd.spawn() {
            tokio::spawn(async move {
                if tokio::time::timeout(Duration::from_secs(5), child.wait()).await.is_err() {
                    let _ = child.kill().await;
                }
            });
        }
    }

    /// Synchronous variant for the exit path (the runtime may be going away).
    pub fn run_blocking(&self, args: Vec<String>) {
        let _ = std::process::Command::new(&self.bin)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

/// monotonic `--seq` for herdr (milliseconds; herdr drops reports whose seq is not higher)
pub fn next_seq() -> u64 {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let mut prev = LAST.load(Ordering::Relaxed);
    loop {
        let next = now.max(prev + 1);
        match LAST.compare_exchange(prev, next, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => return next,
            Err(p) => prev = p,
        }
    }
}

/// herdr rejects resume argv with apostrophes or control characters
fn resume_safe(s: &str) -> bool {
    !s.chars().any(|c| c == '\'' || c.is_control())
}

fn sanitize_message(m: &str) -> String {
    let flat: String = m.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    crate::util::truncate_chars(flat.trim(), 200)
}

fn on_path(cmd: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(cmd).is_file()))
}

// ---- daemon state + loop -------------------------------------------------------------------------------

#[derive(Debug, Default)]
struct HubState {
    settings: HerdrSettings,
    snapshot: ImportSnapshot,
    endpoints: Vec<HerdrEndpoint>,
    exported: usize,
    last_error: Option<String>,
}

/// Shared herdr state of the daemon (settings, last import, status).
pub struct HerdrHub {
    state: Mutex<HubState>,
    /// bumped whenever the import snapshot changes (the runner forwards it to the server)
    changed: watch::Sender<u64>,
    /// bumped when settings change (wakes the loop)
    wake: watch::Sender<u64>,
}

impl Default for HerdrHub {
    fn default() -> Self {
        Self { state: Mutex::new(HubState::default()), changed: watch::channel(0).0, wake: watch::channel(0).0 }
    }
}

/// `herdr.status`
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HerdrStatus {
    pub settings: HerdrSettings,
    pub available: bool,
    pub endpoints: Vec<HerdrEndpoint>,
    pub exported: usize,
    pub imported: usize,
    pub last_error: Option<String>,
}

impl HerdrHub {
    fn lock(&self) -> std::sync::MutexGuard<'_, HubState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn settings(&self) -> HerdrSettings {
        self.lock().settings
    }

    pub fn set_settings(&self, s: HerdrSettings) {
        let mut st = self.lock();
        if st.settings == s {
            return;
        }
        st.settings = s;
        if !s.import && st.snapshot != ImportSnapshot::default() {
            st.snapshot = ImportSnapshot::default();
            self.changed.send_modify(|v| *v += 1);
        }
        drop(st);
        self.wake.send_modify(|v| *v += 1);
    }

    pub fn snapshot(&self) -> ImportSnapshot {
        self.lock().snapshot.clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changed.subscribe()
    }

    pub fn set_snapshot(&self, snap: ImportSnapshot) -> bool {
        let mut st = self.lock();
        if st.snapshot == snap {
            return false;
        }
        st.snapshot = snap;
        drop(st);
        self.changed.send_modify(|v| *v += 1);
        true
    }

    pub fn status(&self) -> HerdrStatus {
        let st = self.lock();
        HerdrStatus {
            settings: st.settings,
            available: st.snapshot.available || (st.settings.export && st.last_error.is_none() && !st.endpoints.is_empty()),
            endpoints: st.endpoints.clone(),
            exported: st.exported,
            imported: st.snapshot.sessions.len(),
            last_error: st.last_error.clone(),
        }
    }

    fn record(&self, endpoints: Vec<HerdrEndpoint>, exported: usize, error: Option<String>) {
        let mut st = self.lock();
        st.endpoints = endpoints;
        st.exported = exported;
        st.last_error = error;
    }

    /// Recent text of an imported pane (`herdr.read` / the server's `local.read`).
    pub async fn read(&self, env: &HerdrEnv, id: &str, lines: Option<u32>) -> Result<String, String> {
        if !self.settings().import {
            return Err("Pokazywanie sesji z herdr jest wyłączone na tym urządzeniu".into());
        }
        let (session, pane) = parse_local_id(id).ok_or("Niepoprawny identyfikator sesji herdr")?;
        if !self.snapshot().sessions.iter().any(|s| s.id == id) {
            return Err("Nie ma takiej sesji herdr (mogła się zakończyć)".into());
        }
        let ep = discover(env).into_iter().find(|e| e.name == session).ok_or("Sesja herdr nie działa")?;
        read_pane(&SocketApi::new(ep.socket), pane, lines).await
    }
}

pub async fn read_pane<A: HerdrApi>(api: &A, pane_id: &str, lines: Option<u32>) -> Result<String, String> {
    let lines = lines.unwrap_or(200).clamp(1, MAX_READ_LINES);
    let r = api.call("pane.read", json!({"pane_id": pane_id, "source": "recent", "lines": lines, "strip_ansi": true})).await?;
    Ok(r.pointer("/read/text").and_then(Value::as_str).unwrap_or("").to_string())
}

/// Effective settings: `runner.json` (server) OR `config.json` (local).
pub fn effective_settings(paths: &crate::paths::Paths, cfg: &crate::config::Config) -> HerdrSettings {
    crate::runner::RunnerConfig::load(paths).herdr.or(cfg.herdr)
}

/// Background loop of the daemon: import + export every 2 s while a direction is on.
pub async fn run(d: Arc<crate::daemon::Daemon>) {
    let mut stop = d.shutdown_signal();
    let mut wake = d.herdr.wake.subscribe();
    let mut exporter = Exporter::default();
    let cmd = AttachCommand { exe: d.self_exe.clone(), socket: d.paths.socket.clone(), state_dir: d.paths.state.clone() };
    let env = HerdrEnv::from_process();
    loop {
        let settings = d.herdr.settings();
        if settings.any() {
            let endpoints = discover(&env);
            let mut error = None;
            if settings.import {
                let apis: Vec<(HerdrEndpoint, SocketApi)> = endpoints.iter().map(|e| (e.clone(), SocketApi::new(&e.socket))).collect();
                let snap = import_all(&apis).await;
                error = snap.error.clone();
                d.herdr.set_snapshot(snap);
            }
            if settings.export {
                // export goes to the default herdr session (the one `herdr` opens)
                match endpoints.iter().find(|e| e.default) {
                    Some(ep) => {
                        let sessions = candidates(&d.list(None, None, None, false));
                        if let Err(e) = exporter.sync(&SocketApi::new(&ep.socket), &sessions, &cmd).await {
                            tracing::debug!(error = %e, "herdr export");
                            error = Some(e);
                        }
                    }
                    None => error = Some("herdr nie działa na tym komputerze".into()),
                }
            }
            d.herdr.record(endpoints, exporter.exported_count(), error);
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
    use std::sync::Mutex as StdMutex;

    type Answer = Box<dyn Fn(&str, &Value) -> Result<Value, String> + Send + Sync>;

    /// In-memory herdr: answers from a closure, records the calls.
    struct Fake {
        calls: StdMutex<Vec<(String, Value)>>,
        answer: Answer,
    }

    impl Fake {
        fn new(answer: impl Fn(&str, &Value) -> Result<Value, String> + Send + Sync + 'static) -> Self {
            Self { calls: StdMutex::new(Vec::new()), answer: Box::new(answer) }
        }
        fn calls(&self) -> Vec<(String, Value)> {
            self.calls.lock().unwrap().clone()
        }
        fn methods(&self) -> Vec<String> {
            self.calls().into_iter().map(|(m, _)| m).collect()
        }
    }

    impl HerdrApi for Fake {
        #[allow(clippy::manual_async_fn)]
        fn call(&self, method: &str, params: Value) -> impl Future<Output = Result<Value, String>> + Send {
            self.calls.lock().unwrap().push((method.to_string(), params.clone()));
            let r = (self.answer)(method, &params);
            async move { r }
        }
    }

    fn cmd() -> AttachCommand {
        AttachCommand { exe: "/opt/hive/hive-core".into(), socket: "/s/hive-core.sock".into(), state_dir: "/s".into() }
    }

    fn cand(id: &str, name: &str) -> ExportCandidate {
        ExportCandidate { id: id.into(), name: name.into(), cwd: "/repo".into() }
    }

    #[test]
    fn discovery_finds_default_named_and_override() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("herdr");
        std::fs::create_dir_all(cfg.join("sessions/work")).unwrap();
        std::fs::create_dir_all(cfg.join("sessions/empty")).unwrap();
        std::fs::write(cfg.join("herdr.sock"), "").unwrap();
        std::fs::write(cfg.join("sessions/work/herdr.sock"), "").unwrap();
        let env = HerdrEnv { xdg_config_home: Some(dir.path().into()), ..Default::default() };
        let eps = discover(&env);
        assert_eq!(eps.iter().map(|e| (e.name.as_str(), e.default)).collect::<Vec<_>>(), vec![("default", true), ("work", false)]);
        // HOME fallback and nothing there
        let none = HerdrEnv { home: Some(dir.path().join("nohome")), ..Default::default() };
        assert!(discover(&none).is_empty());
        // explicit socket comes first, no duplicates
        let ov = HerdrEnv { socket_path: Some(cfg.join("herdr.sock")), xdg_config_home: Some(dir.path().into()), ..Default::default() };
        assert_eq!(discover(&ov).len(), 2);
    }

    #[test]
    fn local_ids_roundtrip() {
        let id = local_id("default", "w1:p2");
        assert_eq!(id, "herdr:default:w1:p2");
        assert_eq!(parse_local_id(&id), Some(("default", "w1:p2")));
        assert_eq!(parse_local_id("herdr:../x:p"), None);
        assert_eq!(parse_local_id("other:a:b"), None);
    }

    #[test]
    fn maps_agents_and_skips_own_exports() {
        let r = json!({"type": "agent_list", "agents": [
            {"pane_id": "w1:p1", "terminal_id": "t1", "workspace_id": "w1", "tab_id": "w1:t1", "focused": true, "agent_status": "working",
             "agent": "claude", "display_agent": "Claude", "terminal_title_stripped": "fix login", "foreground_cwd": "/repo", "revision": 3},
            {"pane_id": "w1:p2", "workspace_id": "w1", "tab_id": "w1:t2", "focused": false, "agent_status": "weird", "agent": "codex"},
            {"pane_id": "w2:p1", "workspace_id": "w2", "tab_id": "w2:t1", "focused": false, "agent_status": "idle",
             "agent_session": {"source": "hive5", "agent": "Hive5", "kind": "id", "value": "s_1"}},
        ]});
        let s = map_agents("default", &r);
        assert_eq!(s.len(), 2);
        assert_eq!(s[0].id, "herdr:default:w1:p1");
        assert_eq!(s[0].agent.as_deref(), Some("Claude"));
        assert_eq!(s[0].title.as_deref(), Some("fix login"));
        assert_eq!(s[0].status, "working");
        assert_eq!(s[0].cwd.as_deref(), Some("/repo"));
        assert!(s[0].focused);
        assert_eq!(s[1].status, "unknown");
        assert_eq!(s[1].agent.as_deref(), Some("codex"));
    }

    #[tokio::test]
    async fn import_reports_availability() {
        let ok = Fake::new(|_, _| Ok(json!({"agents": [{"pane_id": "w1:p1", "agent_status": "blocked", "agent": "claude"}]})));
        let down = Fake::new(|_, _| Err("herdr niedostępny".into()));
        let ep = |n: &str| HerdrEndpoint { name: n.into(), socket: format!("/x/{n}").into(), default: n == "default" };
        let snap = import_all(&[(ep("default"), ok), (ep("work"), down)]).await;
        assert!(snap.available);
        assert_eq!(snap.sessions.len(), 1);
        assert_eq!(snap.sessions[0].status, "blocked");
        assert!(snap.error.is_none());
        let snap = import_all(&[(ep("default"), Fake::new(|_, _| Err("herdr niedostępny".into())))]).await;
        assert!(!snap.available);
        assert_eq!(snap.error.as_deref(), Some("herdr niedostępny"));
        assert!(import_all::<Fake>(&[]).await == ImportSnapshot::default());
    }

    #[tokio::test]
    async fn export_creates_workspace_once_and_replaces_its_shell_tab() {
        let fake = Fake::new(|m, _| match m {
            "agent.list" => Ok(json!({"agents": []})),
            "workspace.list" => Ok(json!({"workspaces": []})),
            "workspace.create" => Ok(json!({"type": "workspace_created", "workspace": {"workspace_id": "w9", "active_tab_id": "w9:t1", "label": "Hive5"}})),
            "layout.apply" => Ok(json!({"type": "layout_apply", "layout": {}})),
            _ => Err("unexpected".into()),
        });
        let mut ex = Exporter::default();
        let n = ex.sync(&fake, &[cand("s_1", "Agent A")], &cmd()).await.unwrap();
        assert_eq!(n, 1);
        let calls = fake.calls();
        let apply = calls.iter().find(|(m, _)| m == "layout.apply").unwrap();
        assert_eq!(apply.1["tab_id"], "w9:t1");
        assert!(apply.1.get("workspace_id").is_none());
        assert_eq!(apply.1["focus"], false);
        assert_eq!(apply.1["tab_label"], "Agent A");
        assert_eq!(apply.1["root"]["command"], json!(["/opt/hive/hive-core", "attach", "s_1", "--control"]));
        assert_eq!(apply.1["root"]["env"]["HIVE_CORE_SOCKET"], "/s/hive-core.sock");
        // second pass: nothing new
        assert_eq!(ex.sync(&fake, &[cand("s_1", "Agent A")], &cmd()).await.unwrap(), 0);
        assert_eq!(fake.methods().iter().filter(|m| *m == "layout.apply").count(), 1);
    }

    #[tokio::test]
    async fn export_reuses_workspace_and_skips_existing_panes() {
        let fake = Fake::new(|m, _| match m {
            "agent.list" => Ok(json!({"agents": [{"pane_id": "w3:p1", "agent_session": {"source": "hive5", "value": "s_old"}}]})),
            "workspace.list" => Ok(json!({"workspaces": [{"workspace_id": "w1", "label": "dev"}, {"workspace_id": "w3", "label": "Hive5"}]})),
            "layout.apply" => Ok(json!({})),
            _ => Err("unexpected".into()),
        });
        let mut ex = Exporter::default();
        let n = ex.sync(&fake, &[cand("s_old", "stara"), cand("s_new", "nowa")], &cmd()).await.unwrap();
        assert_eq!(n, 1);
        let calls = fake.calls();
        assert!(!calls.iter().any(|(m, _)| m == "workspace.create"));
        let applies: Vec<&Value> = calls.iter().filter(|(m, _)| m == "layout.apply").map(|(_, p)| p).collect();
        assert_eq!(applies.len(), 1);
        assert_eq!(applies[0]["workspace_id"], "w3");
        assert_eq!(applies[0]["root"]["command"][2], "s_new");
        assert_eq!(ex.exported_count(), 2);
        // sessions that ended are forgotten
        ex.sync(&fake, &[], &cmd()).await.unwrap();
        assert_eq!(ex.exported_count(), 0);
    }

    #[tokio::test]
    async fn export_surfaces_herdr_errors() {
        let fake = Fake::new(|m, _| match m {
            "agent.list" => Ok(json!({"agents": []})),
            "workspace.list" => Ok(json!({"workspaces": [{"workspace_id": "w3", "label": "Hive5"}]})),
            "layout.apply" => Err("herdr layout.apply: not_found — workspace w3 not found".into()),
            _ => Err("unexpected".into()),
        });
        let mut ex = Exporter::default();
        assert!(ex.sync(&fake, &[cand("s_1", "a")], &cmd()).await.is_err());
        assert_eq!(ex.exported_count(), 0, "failed export is retried next pass");
    }

    #[test]
    fn report_arguments() {
        let r = Reporter { bin: "/usr/local/bin/herdr".into(), pane_id: "w1:p3".into(), resume: false };
        let a = r.report_args("s_1", "blocked", Some("Zgoda:\nBash rm -rf"), 42);
        assert_eq!(
            a,
            vec![
                "pane",
                "report-agent",
                "w1:p3",
                "--source",
                "hive5",
                "--agent",
                "Hive5",
                "--state",
                "blocked",
                "--seq",
                "42",
                "--agent-session-id",
                "s_1",
                "--message",
                "Zgoda: Bash rm -rf"
            ]
        );
        let with_resume = Reporter { resume: true, ..r.clone() }.report_args("s_1", "done", None, 43);
        assert_eq!(with_resume[8], "idle");
        assert_eq!(&with_resume[with_resume.len() - 5..], &["--", "hive-core", "attach", "s_1", "--control"]);
        assert_eq!(r.release_args(44), vec!["pane", "release-agent", "w1:p3", "--source", "hive5", "--agent", "Hive5", "--seq", "44"]);
        assert_eq!(herdr_state("error"), "idle");
        assert_eq!(herdr_state("working"), "working");
        let a = next_seq();
        assert!(next_seq() > a);
    }

    #[test]
    fn hub_tracks_changes() {
        let hub = HerdrHub::default();
        let mut rx = hub.subscribe();
        let snap = ImportSnapshot { available: true, sessions: vec![], error: None };
        assert!(hub.set_snapshot(snap.clone()));
        assert!(!hub.set_snapshot(snap));
        assert!(rx.has_changed().unwrap());
        rx.mark_unchanged();
        hub.set_settings(HerdrSettings { export: false, import: true });
        assert!(hub.settings().import);
        // turning the import off clears what was imported
        hub.set_settings(HerdrSettings::default());
        assert_eq!(hub.snapshot(), ImportSnapshot::default());
        assert!(rx.has_changed().unwrap());
        assert_eq!(
            HerdrSettings { export: true, import: false }.or(HerdrSettings { export: false, import: true }),
            HerdrSettings { export: true, import: true }
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn socket_client_talks_ndjson() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("herdr.sock");
        let listener = tokio::net::UnixListener::bind(&sock).unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((s, _)) = listener.accept().await else { break };
                tokio::spawn(async move {
                    let (r, mut w) = s.into_split();
                    let mut lines = BufReader::new(r).lines();
                    while let Ok(Some(l)) = lines.next_line().await {
                        let req: Value = serde_json::from_str(&l).unwrap();
                        let id = req["id"].clone();
                        // an unrelated event line first: the client must skip it
                        let _ = w.write_all(b"{\"event\":\"pane_created\",\"data\":{}}\n").await;
                        let resp = if req["method"] == "pane.read" {
                            json!({"id": id, "result": {"type": "pane_read", "read": {"pane_id": req["params"]["pane_id"], "text": "hello\nworld"}}})
                        } else {
                            json!({"id": id, "error": {"code": "unknown_method", "message": "nope"}})
                        };
                        let _ = w.write_all(format!("{resp}\n").as_bytes()).await;
                    }
                });
            }
        });
        let api = SocketApi::new(&sock);
        assert_eq!(read_pane(&api, "w1:p1", Some(9999)).await.unwrap(), "hello\nworld");
        let err = api.call("bogus", json!({})).await.unwrap_err();
        assert!(err.contains("unknown_method") && err.contains("nope"), "{err}");
        let gone = SocketApi::new(dir.path().join("missing.sock")).call("ping", json!({})).await.unwrap_err();
        assert!(gone.contains("niedostępny"), "{gone}");
    }
}
