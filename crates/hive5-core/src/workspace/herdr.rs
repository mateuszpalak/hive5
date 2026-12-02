//! herdr integration (docs/HIVE5-CORE.md §17), opt-in per device, both directions: the first
//! [`ExternalWorkspace`] adapter (PLQ-543, [`HerdrWorkspace`]).
//!
//! herdr comes in two shapes and both are supported:
//!
//! - **herdr core** (`hc`, the `herdr-core` daemon behind the Herdr desktop app, ≥ 0.1): JSON-RPC 2.0
//!   lines on `~/.local/state/herdr-core/<session>/<session>.sock` (`HC_SOCKET`, `socket =` in
//!   `~/.config/herdr-core/config.toml`, `HC_TERMINAL_SOCKET` inside its terminals). Every terminal
//!   the app shows is an hc terminal; a program reports its state with OSC 7501.
//! - **herdr TUI** (≤ 0.9, "legacy"): NDJSON `{id, method, params}` on `~/.config/herdr/herdr.sock`
//!   (named sessions in `sessions/<name>/herdr.sock`, `HERDR_SOCKET_PATH`), panes report with
//!   `herdr pane report-agent`.
//!
//! - **export**: every live Hive5 Core session gets a terminal in herdr running
//!   `hive5-core attach <id> --control`, which shows the live session and reports its state
//!   (hc: an hc terminal labelled `herdr.space=<Hive5 space>`, shown by the Herdr app in its own
//!   space; legacy: a tab in a "Hive5" workspace).
//! - **import**: herdr's agents (hc: terminals that report a status, `terminal.list`; legacy:
//!   `agent.list`) are collected as *local sessions*; the runner reports them to the Hive5 server,
//!   which lists them read-only. `herdr.read` returns an agent's recent text.
//!
//! Nothing here runs when both directions are off, and an absent herdr only means "no sessions".
//! Towards herdr this code only lists, reads and starts its own terminals.

use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::watch;

use super::{ExternalWorkspace, IntegrationSettings, Probe};
use crate::types::CoreSession;

pub use super::{ExportCandidate, ImportSnapshot, LocalSession};

/// `LocalSession.source`, the settings key and the experimental feature id (D46)
pub const ID: &str = "herdr";

/// `--source` of our `pane report-agent` calls (legacy) and `app=` of our OSC 7501 reports (hc)
pub const SOURCE: &str = "hive5";
/// agent name herdr shows for exported sessions
pub const AGENT_LABEL: &str = "Hive5";
/// herdr workspace that holds exported sessions (legacy)
pub const WORKSPACE_LABEL: &str = "Hive5";
/// label opting a single session out of the export
pub const LABEL_NO_EXPORT: &str = "hive.herdr";
/// hc label marking terminals Hive5 started (value `1`)
pub const HC_LABEL_EXPORT: &str = "hive5";
/// hc label holding the Hive5 session id of an exported terminal
pub const HC_LABEL_SESSION: &str = "hive5.session";

const CALL_TIMEOUT: Duration = Duration::from_secs(3);
const TICK: Duration = Duration::from_secs(2);
const PROBE_EVERY: Duration = Duration::from_secs(30);
const MAX_IMPORTED: usize = 200;
const MAX_READ_LINES: u32 = 400;
/// hc protocol generation this code speaks
pub(crate) const HC_GENERATION: u64 = 1;

/// The Herdr app space that holds exported sessions: an id the app does not know becomes a new
/// space (named after the folder of its first terminal), so a fixed id keeps them together.
pub fn hc_space_id() -> String {
    // "sp" + 32 hex digits, like the app's own ids; 4869766535 = "Hive5"
    format!("sp{:0<32}", "4869766535")
}

/// Which directions are on. Stored in `runner.json` (`herdr`, pushed by the server's
/// `device.settings`) and/or `config.json` (`herdr`, local override); either one enables.
pub type HerdrSettings = IntegrationSettings;

// ---- discovery ------------------------------------------------------------------------------------

/// Which herdr speaks on a socket.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Flavor {
    /// herdr core (`hc` / `herdr-core`, the Herdr app)
    Core,
    /// herdr TUI ≤ 0.9 (`herdr.sock`)
    Legacy,
}

/// The environment discovery depends on (tests pass their own).
#[derive(Debug, Clone, Default)]
pub struct HerdrEnv {
    pub socket_path: Option<PathBuf>,
    pub xdg_config_home: Option<PathBuf>,
    pub xdg_state_home: Option<PathBuf>,
    pub xdg_runtime_dir: Option<PathBuf>,
    pub home: Option<PathBuf>,
    /// `HC_SOCKET`
    pub hc_socket: Option<PathBuf>,
    /// `HC_TERMINAL_SOCKET` (set inside an hc terminal)
    pub hc_terminal_socket: Option<PathBuf>,
    /// `HC_SESSION`
    pub hc_session: Option<String>,
}

impl HerdrEnv {
    pub fn from_process() -> Self {
        let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
        Self {
            socket_path: var("HERDR_SOCKET_PATH"),
            xdg_config_home: var("XDG_CONFIG_HOME"),
            xdg_state_home: var("XDG_STATE_HOME"),
            xdg_runtime_dir: var("XDG_RUNTIME_DIR"),
            home: var("HOME"),
            hc_socket: var("HC_SOCKET"),
            hc_terminal_socket: var("HC_TERMINAL_SOCKET"),
            hc_session: std::env::var("HC_SESSION").ok().filter(|s| valid_session_name(s)),
        }
    }

    fn config_home(&self) -> Option<PathBuf> {
        self.xdg_config_home.clone().or_else(|| self.home.as_ref().map(|h| h.join(".config")))
    }

    /// herdr TUI's config dir (same rule as herdr's `config_dir()` on unix).
    pub fn config_dir(&self) -> Option<PathBuf> {
        self.config_home().map(|c| c.join("herdr"))
    }

    /// hc's state dir (`$XDG_STATE_HOME/herdr-core`, else `~/.local/state/herdr-core`)
    pub fn hc_state_dir(&self) -> Option<PathBuf> {
        self.xdg_state_home.clone().or_else(|| self.home.as_ref().map(|h| h.join(".local").join("state"))).map(|s| s.join("herdr-core"))
    }

    /// `socket = "…"` from `~/.config/herdr-core/config.toml`
    fn hc_config_socket(&self) -> Option<PathBuf> {
        let text = std::fs::read_to_string(self.config_home()?.join("herdr-core").join("config.toml")).ok()?;
        config_socket(&text).map(|s| match (s.strip_prefix("~/"), &self.home) {
            (Some(rest), Some(h)) => h.join(rest),
            _ => PathBuf::from(s),
        })
    }

    /// Where the default sockets would be, for "not found" messages.
    pub fn searched(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(p) = &self.hc_socket {
            out.push(p.display().to_string());
        }
        if let Some(d) = self.hc_state_dir() {
            let s = self.hc_session.clone().unwrap_or_else(|| "default".into());
            out.push(d.join(&s).join(format!("{s}.sock")).display().to_string());
        }
        if let Some(p) = &self.socket_path {
            out.push(p.display().to_string());
        }
        if let Some(d) = self.config_dir() {
            out.push(d.join("herdr.sock").display().to_string());
        }
        out
    }
}

/// the `socket` key of hc's config.toml (top level, a basic or literal TOML string)
fn config_socket(toml: &str) -> Option<String> {
    for line in toml.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            break; // only top-level keys
        }
        let Some((k, v)) = line.split_once('=') else { continue };
        if k.trim() != "socket" {
            continue;
        }
        let v = v.trim();
        let quote = v.chars().next().filter(|c| *c == '"' || *c == '\'')?;
        let inner = &v[1..];
        let end = inner.find(quote)?;
        let s = &inner[..end];
        return (!s.is_empty()).then(|| s.to_string());
    }
    None
}

/// One herdr server (an hc session, the default herdr or a named herdr session).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct HerdrEndpoint {
    /// `hc` / `hc-<session>` for herdr core, `default` / `<session>` for the herdr TUI
    pub name: String,
    pub socket: PathBuf,
    pub default: bool,
    pub flavor: Flavor,
}

fn hc_name(session: &str) -> String {
    if session == "default" {
        "hc".into()
    } else {
        format!("hc-{session}")
    }
}

/// herdr sockets present on disk, herdr core first. A present socket file does not mean the
/// server runs (a stale one simply fails to connect).
pub fn discover(env: &HerdrEnv) -> Vec<HerdrEndpoint> {
    let mut out: Vec<HerdrEndpoint> = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |out: &mut Vec<HerdrEndpoint>, name: String, socket: PathBuf, default: bool, flavor: Flavor| {
        let key = std::fs::canonicalize(&socket).unwrap_or_else(|_| socket.clone());
        if seen.insert(key) && !out.iter().any(|e| e.name == name) {
            out.push(HerdrEndpoint { name, socket, default, flavor });
        }
    };
    let is_sock = |p: &Path| p.exists();

    // ---- herdr core (hc)
    let hc_session = env.hc_session.clone().unwrap_or_else(|| "default".into());
    for p in [env.hc_socket.clone(), env.hc_config_socket(), env.hc_terminal_socket.clone()].into_iter().flatten() {
        if is_sock(&p) {
            push(&mut out, hc_name(&hc_session), p, hc_session == "default", Flavor::Core);
        }
    }
    let mut hc_dirs: Vec<(PathBuf, bool)> = Vec::new();
    if let Some(d) = env.hc_state_dir() {
        hc_dirs.push((d, true));
    }
    if let Some(r) = &env.xdg_runtime_dir {
        hc_dirs.push((r.join("herdr-core"), false));
    }
    for (dir, nested) in hc_dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        let mut found: Vec<(String, PathBuf)> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                if nested {
                    // <state>/herdr-core/<session>/<session>.sock
                    let sock = e.path().join(format!("{name}.sock"));
                    (valid_session_name(&name) && is_sock(&sock)).then_some((name, sock))
                } else {
                    // <runtime>/herdr-core/<session>.sock
                    let session = name.strip_suffix(".sock")?.to_string();
                    (valid_session_name(&session) && !session.contains('.')).then(|| (session, e.path()))
                }
            })
            .collect();
        found.sort_by_key(|(n, _)| (n != "default", n.clone()));
        for (session, sock) in found {
            push(&mut out, hc_name(&session), sock, session == "default", Flavor::Core);
        }
    }

    // ---- herdr TUI (legacy)
    if let Some(p) = &env.socket_path {
        if is_sock(p) {
            push(&mut out, "default".into(), p.clone(), true, Flavor::Legacy);
        }
    }
    if let Some(dir) = env.config_dir() {
        let sock = dir.join("herdr.sock");
        if is_sock(&sock) {
            push(&mut out, "default".into(), sock, true, Flavor::Legacy);
        }
        if let Ok(entries) = std::fs::read_dir(dir.join("sessions")) {
            let mut named: Vec<(String, PathBuf)> = entries
                .flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    let sock = e.path().join("herdr.sock");
                    (valid_session_name(&name) && !name.starts_with("hc") && is_sock(&sock)).then_some((name, sock))
                })
                .collect();
            named.sort();
            for (name, sock) in named {
                push(&mut out, name, sock, false, Flavor::Legacy);
            }
        }
    }
    out
}

/// The endpoint new exports go to: herdr core's default session, else any hc, else herdr's default.
pub fn export_target(endpoints: &[HerdrEndpoint]) -> Option<&HerdrEndpoint> {
    endpoints
        .iter()
        .find(|e| e.flavor == Flavor::Core && e.default)
        .or_else(|| endpoints.iter().find(|e| e.flavor == Flavor::Core))
        .or_else(|| endpoints.iter().find(|e| e.flavor == Flavor::Legacy && e.default))
}

fn valid_session_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') && name != "." && name != ".."
}

/// "nothing found" message with the paths that were looked at
pub fn not_found_message(env: &HerdrEnv) -> String {
    let searched = env.searched();
    if searched.is_empty() {
        "herdr was not found on this computer".into()
    } else {
        format!("herdr was not found on this computer (looked in: {}). Start the Herdr app.", searched.join(", "))
    }
}

// ---- client -----------------------------------------------------------------------------------------

/// A herdr API endpoint (the real socket or a test fake).
pub trait HerdrApi: Send + Sync {
    fn call(&self, method: &str, params: Value) -> impl Future<Output = Result<Value, String>> + Send;
}

/// herdr's socket. One connection per call (both herdrs serve many short connections; event
/// subscriptions are not used, polling keeps the daemon simple and stateless towards herdr).
pub struct SocketApi {
    pub socket: PathBuf,
    pub timeout: Duration,
    pub flavor: Flavor,
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

impl SocketApi {
    pub fn new(socket: impl Into<PathBuf>, flavor: Flavor) -> Self {
        Self { socket: socket.into(), timeout: CALL_TIMEOUT, flavor }
    }

    pub fn for_endpoint(ep: &HerdrEndpoint) -> Self {
        Self::new(&ep.socket, ep.flavor)
    }
}

impl HerdrApi for SocketApi {
    #[allow(clippy::manual_async_fn)]
    fn call(&self, method: &str, params: Value) -> impl Future<Output = Result<Value, String>> + Send {
        let socket = self.socket.clone();
        let timeout = self.timeout;
        let flavor = self.flavor;
        let method = method.to_string();
        async move {
            match tokio::time::timeout(timeout, call_socket(&socket, flavor, &method, params)).await {
                Ok(r) => r,
                Err(_) => Err(format!("herdr did not answer {method}")),
            }
        }
    }
}

/// `{code, message, data: {kind}}` → readable text (codes are strings in herdr TUI, numbers in hc)
pub(crate) fn error_text(method: &str, e: &Value) -> String {
    let kind = e.pointer("/data/kind").and_then(Value::as_str).map(str::to_string);
    let code = kind.or_else(|| match e.get("code") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    });
    let msg = e.get("message").and_then(Value::as_str).unwrap_or("");
    let code = code.unwrap_or_else(|| "error".into());
    format!("herdr {method}: {code}{}", if msg.is_empty() || msg == code { String::new() } else { format!(" ({msg})") })
}

#[cfg(unix)]
async fn call_socket(socket: &Path, flavor: Flavor, method: &str, params: Value) -> Result<Value, String> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let stream = tokio::net::UnixStream::connect(socket).await.map_err(|e| format!("herdr unavailable ({}): {e}", socket.display()))?;
    let (r, mut w) = stream.into_split();
    let n = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let (id, req) = match flavor {
        Flavor::Core => (json!(n), json!({"jsonrpc": "2.0", "id": n, "method": method, "params": params})),
        Flavor::Legacy => {
            let id = format!("hive_{n}");
            (json!(id), json!({"id": id, "method": method, "params": params}))
        }
    };
    let mut line = req.to_string();
    line.push('\n');
    w.write_all(line.as_bytes()).await.map_err(|e| e.to_string())?;
    w.flush().await.map_err(|e| e.to_string())?;
    let mut lines = BufReader::new(r).lines();
    loop {
        let Some(l) = lines.next_line().await.map_err(|e| e.to_string())? else {
            return Err(format!("herdr closed the connection ({method})"));
        };
        if l.len() > 8 * 1024 * 1024 {
            return Err("herdr reply too large".into());
        }
        let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
        if v.get("id") != Some(&id) {
            continue; // events or other ids
        }
        if let Some(e) = v.get("error") {
            return Err(error_text(method, e));
        }
        return Ok(v.get("result").cloned().unwrap_or(Value::Null));
    }
}

#[cfg(not(unix))]
async fn call_socket(_socket: &Path, _flavor: Flavor, _method: &str, _params: Value) -> Result<Value, String> {
    Err("the herdr integration works on macOS and Linux".into())
}

// ---- probe (diagnostics) -------------------------------------------------------------------------------

/// What one endpoint answered to a handshake (`herdr.status`, Settings → Devices).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EndpointProbe {
    pub name: String,
    pub flavor: Flavor,
    pub socket: PathBuf,
    pub ok: bool,
    /// herdr-core's version (hc only)
    pub version: Option<String>,
    pub error: Option<String>,
}

/// hc: `hello` (generation + version); legacy herdr: `workspace.list` (it has no version call).
pub async fn probe<A: HerdrApi>(ep: &HerdrEndpoint, api: &A) -> EndpointProbe {
    let mut p = EndpointProbe { name: ep.name.clone(), flavor: ep.flavor, socket: ep.socket.clone(), ok: false, version: None, error: None };
    match ep.flavor {
        Flavor::Core => match api.call("hello", json!({"generation": HC_GENERATION})).await {
            Ok(r) => {
                p.version = r.get("version").and_then(Value::as_str).map(str::to_string);
                p.ok = true;
            }
            Err(e) if e.contains("unsupported_generation") => {
                p.error = Some(format!("This herdr-core version speaks a different protocol generation than Hive5 ({HC_GENERATION}): update Hive5 or herdr"));
            }
            Err(e) => p.error = Some(e),
        },
        Flavor::Legacy => match api.call("workspace.list", json!({})).await {
            Ok(_) => p.ok = true,
            Err(e) => p.error = Some(e),
        },
    }
    p
}

// ---- import (herdr → Hive5) ---------------------------------------------------------------------------

// A herdr agent is a [`LocalSession`] with id `herdr:<endpoint name>:<pane id / hc terminal
// address>`, `workspace` (and, for older servers, `herdrSession`) = the endpoint name, and `agent`
// = what herdr detected (claude, codex, pi …; hc: the program's own `app`, e.g. claude-code).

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

fn known_status(s: &str) -> String {
    match s {
        s @ ("idle" | "working" | "blocked" | "done") => s.to_string(),
        _ => "unknown".to_string(),
    }
}

/// legacy `agent.list` result → local sessions (our own exported panes are left out).
pub fn map_agents(session: &str, result: &Value) -> Vec<LocalSession> {
    let agents = result.get("agents").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out = Vec::new();
    for a in agents {
        if a.pointer("/agent_session/source").and_then(Value::as_str) == Some(SOURCE) {
            continue;
        }
        let Some(pane_id) = opt_str(&a, "pane_id") else { continue };
        let status = known_status(a.get("agent_status").and_then(Value::as_str).unwrap_or("unknown"));
        let title = opt_str(&a, "title").or_else(|| opt_str(&a, "terminal_title_stripped")).or_else(|| opt_str(&a, "label")).or_else(|| opt_str(&a, "name"));
        out.push(LocalSession {
            id: local_id(session, &pane_id),
            source: ID.into(),
            workspace: session.to_string(),
            herdr_session: Some(session.to_string()),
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

/// hc `terminal.list` result → local sessions: live terminals whose program reports a status
/// (hc's agents: Claude Code, Codex …; plain shells report none). Our own exports are left out.
pub fn map_terminals(session: &str, result: &Value) -> Vec<LocalSession> {
    let terminals = result.get("terminals").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out = Vec::new();
    for t in terminals {
        if t.get("state").and_then(Value::as_str) != Some("live") {
            continue;
        }
        let labels = t.get("labels").cloned().unwrap_or(Value::Null);
        if labels.get(HC_LABEL_SESSION).is_some() {
            continue;
        }
        let Some(status) = t.get("status").filter(|s| s.is_object()) else { continue };
        let Some(address) = opt_str(&t, "address") else { continue };
        if address.chars().count() > 64 {
            continue;
        }
        let state = status.get("state").and_then(Value::as_str).unwrap_or("unknown");
        let title = opt_str(status, "title").or_else(|| opt_str(&labels, "where")).or_else(|| opt_str(&t, "name")).or_else(|| opt_str(&t, "title"));
        let cwd = t.pointer("/foreground/cwd").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string).or_else(|| opt_str(&t, "cwd"));
        let short = |k: &str| opt_str(&labels, k).filter(|s| s.len() <= 64).unwrap_or_default();
        out.push(LocalSession {
            id: local_id(session, &address),
            source: ID.into(),
            workspace: session.to_string(),
            herdr_session: Some(session.to_string()),
            workspace_id: short("herdr.space"),
            tab_id: short("herdr.tab"),
            agent: opt_str(status, "app").map(|a| crate::util::truncate_chars(&a, 80)),
            title,
            status: known_status(state),
            cwd,
            focused: false,
            pane_id: address,
        });
    }
    out
}

/// Collect the agents of every reachable herdr server.
pub async fn import_all<A: HerdrApi>(endpoints: &[(HerdrEndpoint, A)]) -> ImportSnapshot {
    let mut snap = ImportSnapshot::default();
    let mut errors = Vec::new();
    for (ep, api) in endpoints {
        let r = match ep.flavor {
            Flavor::Core => api.call("terminal.list", json!({})).await.map(|r| map_terminals(&ep.name, &r)),
            Flavor::Legacy => api.call("agent.list", json!({})).await.map(|r| map_agents(&ep.name, &r)),
        };
        match r {
            Ok(s) => {
                snap.available = true;
                snap.sessions.extend(s);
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

/// Sessions to export: alive, not opted out (`hive.herdr=off`).
pub fn candidates(sessions: &[CoreSession]) -> Vec<ExportCandidate> {
    super::candidates(sessions, LABEL_NO_EXPORT)
}

/// How a herdr terminal reaches the daemon.
#[derive(Debug, Clone)]
pub struct AttachCommand {
    /// absolute path of hive5-core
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
            "HIVE5_CORE_SOCKET": self.socket.to_string_lossy(),
            "HIVE5_CORE_STATE_DIR": self.state_dir.to_string_lossy(),
        })
    }
}

/// Opens herdr terminals for Hive5 sessions. A session is exported once per daemon lifetime:
/// closing it in herdr is respected (no reopening). After a daemon restart, terminals still
/// showing a Hive5 session (hc label `hive5.session`, legacy `agent_session` source `hive5`)
/// count as exported.
#[derive(Debug, Default)]
pub struct Exporter {
    exported: HashSet<String>,
    workspace_id: Option<String>,
}

impl Exporter {
    pub fn exported_count(&self) -> usize {
        self.exported.len()
    }

    /// One pass; returns how many terminals were opened.
    pub async fn sync<A: HerdrApi>(&mut self, flavor: Flavor, api: &A, sessions: &[ExportCandidate], cmd: &AttachCommand) -> Result<usize, String> {
        let alive: HashSet<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        self.exported.retain(|id| alive.contains(id.as_str()));
        if sessions.iter().all(|s| self.exported.contains(&s.id)) {
            return Ok(0);
        }
        match flavor {
            Flavor::Core => self.sync_core(api, sessions, &alive, cmd).await,
            Flavor::Legacy => self.sync_legacy(api, sessions, &alive, cmd).await,
        }
    }

    async fn sync_core<A: HerdrApi>(&mut self, api: &A, sessions: &[ExportCandidate], alive: &HashSet<&str>, cmd: &AttachCommand) -> Result<usize, String> {
        // terminals that already show a Hive5 session (after a daemon restart)
        let list = api.call("terminal.list", json!({"labels": {HC_LABEL_EXPORT: "1"}})).await?;
        for t in list.get("terminals").and_then(Value::as_array).into_iter().flatten() {
            if let Some(v) = t.get("labels").and_then(|l| l.get(HC_LABEL_SESSION)).and_then(Value::as_str) {
                if alive.contains(v) {
                    self.exported.insert(v.to_string());
                }
            }
        }
        let mut opened = 0;
        for s in sessions {
            if self.exported.contains(&s.id) {
                continue;
            }
            let params = json!({
                "argv": cmd.argv(&s.id),
                "cwd": s.cwd,
                "env": cmd.env(),
                "labels": {HC_LABEL_EXPORT: "1", HC_LABEL_SESSION: s.id, "herdr.space": hc_space_id()},
                // our own top-level terminal: not a child of whoever runs the daemon, never typed
                // into anyone, removed from hc's registry once the session ends
                "no_parent": true,
                "no_notify": true,
                "outlive_parent": true,
                "rm": true,
            });
            api.call("terminal.run", params).await?;
            self.exported.insert(s.id.clone());
            opened += 1;
        }
        Ok(opened)
    }

    async fn sync_legacy<A: HerdrApi>(&mut self, api: &A, sessions: &[ExportCandidate], alive: &HashSet<&str>, cmd: &AttachCommand) -> Result<usize, String> {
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
        for s in sessions {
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

    /// The "Hive5" workspace (found by label, else created). Returns `(id, tab to replace)`.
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
        let id = ws.get("workspace_id").and_then(Value::as_str).ok_or("herdr returned no workspace id")?.to_string();
        let tab = ws.get("active_tab_id").and_then(Value::as_str).map(str::to_string);
        self.workspace_id = Some(id.clone());
        Ok((id, tab))
    }
}

// ---- state reporting from inside herdr (`hive5-core attach`) ----------------------------------------------

/// legacy herdr's reportable state for a Hive5 status (`done` is derived by herdr itself).
pub fn herdr_state(status: &str) -> &'static str {
    match status {
        "working" => "working",
        "blocked" => "blocked",
        _ => "idle",
    }
}

/// hc's OSC 7501 state for a Hive5 status (idle, working, done, blocked or error).
pub fn hc_state(status: &str) -> &'static str {
    match status {
        "working" => "working",
        "blocked" => "blocked",
        "done" => "done",
        "error" => "error",
        _ => "idle",
    }
}

/// How `hive5-core attach` tells herdr about the session it shows.
#[derive(Debug, Clone)]
pub enum Reporter {
    /// inside an hc terminal (`HC_TERMINAL_ID`) or a Rex block (`REX_BLOCK`, §17.10, Rex's
    /// Program Status Protocol is the same OSC 7501): reports on our own output
    Core,
    /// inside a legacy herdr pane (`HERDR_ENV=1`): `herdr pane report-agent`
    Pane(PaneReporter),
}

impl Reporter {
    pub fn from_env() -> Option<Self> {
        // a herdr TUI pane inside an hc terminal is the innermost one: our output lands in the pane
        if let Some(p) = PaneReporter::from_env() {
            return Some(Self::Pane(p));
        }
        ["HC_TERMINAL_ID", "REX_BLOCK"].iter().any(|k| std::env::var(k).is_ok_and(|v| !v.is_empty())).then_some(Self::Core)
    }
}

/// One OSC 7501 report: `ESC ] 7501 ; state=…:app=…[:title=<base64>][:msg=<base64>] BEL`.
/// hc rejects a report whose title/msg is not base64.
pub fn osc_report(status: &str, title: Option<&str>, message: Option<&str>) -> Vec<u8> {
    use base64::Engine;
    let b64 = |s: &str| base64::engine::general_purpose::STANDARD.encode(s.as_bytes());
    let mut p = format!("\x1b]7501;state={}:app={SOURCE}", hc_state(status));
    // Rex's Program Status Protocol (§17.10) drops a title over 192 bytes (decoded): cut it on a
    // character boundary
    if let Some(t) = title.map(sanitize_message).map(|t| truncate_bytes(&t, 192)).filter(|t| !t.is_empty()) {
        p.push_str(&format!(":title={}", b64(&t)));
    }
    if let Some(m) = message.map(sanitize_message).filter(|m| !m.is_empty()) {
        p.push_str(&format!(":msg={}", b64(&m)));
        if status == "blocked" {
            p.push_str(":kind=permission");
        }
    }
    p.push('\x07');
    p.into_bytes()
}

/// Window title (OSC 2): what herdr shows for a terminal without its own title.
pub fn osc_title(title: &str) -> Vec<u8> {
    format!("\x1b]2;{}\x07", sanitize_message(title)).into_bytes()
}

/// Tracks whether a byte stream written to the terminal currently ends inside an escape
/// sequence or a UTF-8 character, so a report is never spliced into the middle of one.
#[derive(Debug, Default, Clone)]
pub struct OutputGate {
    state: EscState,
    utf8_left: u8,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum EscState {
    #[default]
    Ground,
    Esc,
    /// CSI / other sequences ended by a final byte 0x40..=0x7e
    Csi,
    /// OSC / DCS / APC / PM / SOS: ended by BEL or ST (ESC \)
    Str,
    StrEsc,
}

impl OutputGate {
    pub fn feed(&mut self, bytes: &[u8]) {
        for &b in bytes {
            if self.utf8_left > 0 {
                if b & 0xc0 == 0x80 {
                    self.utf8_left -= 1;
                    continue;
                }
                self.utf8_left = 0;
            }
            self.state = match (self.state, b) {
                (EscState::Ground, 0x1b) => EscState::Esc,
                (EscState::Ground, b) => {
                    self.utf8_left = match b {
                        0xc0..=0xdf => 1,
                        0xe0..=0xef => 2,
                        0xf0..=0xf7 => 3,
                        _ => 0,
                    };
                    EscState::Ground
                }
                (EscState::Esc, b'[') => EscState::Csi,
                (EscState::Esc, b']' | b'P' | b'_' | b'^' | b'X') => EscState::Str,
                // ESC ( B and friends: one more byte
                (EscState::Esc, 0x20..=0x2f) => EscState::Csi,
                (EscState::Esc, _) => EscState::Ground,
                (EscState::Csi, 0x40..=0x7e) => EscState::Ground,
                (EscState::Csi, 0x1b) => EscState::Esc,
                (EscState::Csi, _) => EscState::Csi,
                (EscState::Str, 0x07) => EscState::Ground,
                (EscState::Str, 0x1b) => EscState::StrEsc,
                (EscState::Str, _) => EscState::Str,
                (EscState::StrEsc, b'\\') => EscState::Ground,
                (EscState::StrEsc, 0x1b) => EscState::StrEsc,
                (EscState::StrEsc, _) => EscState::Str,
            };
        }
    }

    /// nothing half-written: a report can go out now
    pub fn safe(&self) -> bool {
        self.state == EscState::Ground && self.utf8_left == 0
    }
}

/// Reports a session's state to the legacy herdr pane the process runs in (`HERDR_ENV=1`).
#[derive(Debug, Clone)]
pub struct PaneReporter {
    pub bin: PathBuf,
    pub pane_id: String,
    /// resume argv after a herdr restart (only when `hive5-core` is on PATH: herdr requires a bare command)
    pub resume: bool,
}

impl PaneReporter {
    pub fn from_env() -> Option<Self> {
        let get = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        if get("HERDR_ENV").as_deref() != Some("1") {
            return None;
        }
        let bin = PathBuf::from(get("HERDR_BIN_PATH")?);
        let pane_id = get("HERDR_PANE_ID")?;
        Some(Self { bin, pane_id, resume: on_path("hive5-core") })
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
            a.extend(["--".into(), "hive5-core".into(), "attach".into(), session_id.into(), "--control".into()]);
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

/// At most `max` bytes of `s`, never splitting a character.
fn truncate_bytes(s: &str, max: usize) -> String {
    let mut end = s.len().min(max);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_string()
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
    probes: Vec<EndpointProbe>,
    export_target: Option<String>,
    searched: Vec<String>,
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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct HerdrStatus {
    pub settings: HerdrSettings,
    /// a herdr server answered
    pub available: bool,
    pub endpoints: Vec<HerdrEndpoint>,
    /// handshake result per endpoint (version, error)
    pub probes: Vec<EndpointProbe>,
    /// endpoint name new exports go to
    pub export_target: Option<String>,
    /// socket paths looked at (filled when nothing was found)
    pub searched: Vec<String>,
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
            available: st.snapshot.available || st.probes.iter().any(|p| p.ok),
            endpoints: st.endpoints.clone(),
            probes: st.probes.clone(),
            export_target: st.export_target.clone(),
            searched: st.searched.clone(),
            exported: st.exported,
            imported: st.snapshot.sessions.len(),
            last_error: st.last_error.clone(),
        }
    }

    fn record(&self, r: Pass) {
        let mut st = self.lock();
        st.endpoints = r.endpoints;
        st.probes = r.probes;
        st.export_target = r.export_target;
        st.searched = r.searched;
        st.exported = r.exported;
        st.last_error = r.error;
    }

    /// Recent text of an imported agent (`herdr.read` / the server's `local.read`).
    pub async fn read(&self, env: &HerdrEnv, id: &str, lines: Option<u32>) -> Result<String, String> {
        self.check(id).map_err(ResolveError::message)?;
        HerdrWorkspace::new(env.clone(), None).read(id, lines).await
    }

    /// An id a caller may use: only while the import is on and only ids the last import pass
    /// found (a caller can never name an arbitrary pane).
    fn check<'a>(&self, id: &'a str) -> Result<(&'a str, &'a str), ResolveError> {
        if !self.settings().import {
            return Err(ResolveError::ImportOff);
        }
        let parsed = parse_local_id(id).ok_or(ResolveError::BadId)?;
        if !self.snapshot().sessions.iter().any(|s| s.id == id) {
            return Err(ResolveError::Gone);
        }
        Ok(parsed)
    }

    /// The herdr server and pane of an imported session (see [`HerdrHub::check`]).
    pub fn resolve(&self, env: &HerdrEnv, id: &str) -> Result<(HerdrEndpoint, String), ResolveError> {
        let (session, pane) = self.check(id)?;
        let ep = find_endpoint(env, session)?;
        Ok((ep, pane.to_string()))
    }
}

fn find_endpoint(env: &HerdrEnv, session: &str) -> Result<HerdrEndpoint, ResolveError> {
    discover(env).into_iter().find(|e| e.name == session).ok_or(ResolveError::NotRunning)
}

/// Why an imported session id does not lead to a herdr pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResolveError {
    ImportOff,
    BadId,
    Gone,
    NotRunning,
}

impl ResolveError {
    pub fn message(self) -> String {
        match self {
            Self::ImportOff => "Showing herdr sessions is turned off on this device",
            Self::BadId => "Invalid herdr session id",
            Self::Gone => "No such herdr session (it may have ended)",
            Self::NotRunning => "The herdr session is not running",
        }
        .into()
    }
}

/// What one loop pass found (for `herdr.status`).
struct Pass {
    endpoints: Vec<HerdrEndpoint>,
    probes: Vec<EndpointProbe>,
    export_target: Option<String>,
    searched: Vec<String>,
    exported: usize,
    error: Option<String>,
}

pub async fn read_pane<A: HerdrApi>(flavor: Flavor, api: &A, pane_id: &str, lines: Option<u32>) -> Result<String, String> {
    let lines = lines.unwrap_or(200).clamp(1, MAX_READ_LINES);
    match flavor {
        Flavor::Core => {
            let r = api.call("terminal.read", json!({"terminal": pane_id, "lines": lines})).await?;
            Ok(r.get("text").and_then(Value::as_str).unwrap_or("").to_string())
        }
        Flavor::Legacy => {
            let r = api.call("pane.read", json!({"pane_id": pane_id, "source": "recent", "lines": lines, "strip_ansi": true})).await?;
            Ok(r.pointer("/read/text").and_then(Value::as_str).unwrap_or("").to_string())
        }
    }
}

/// Effective settings: `runner.json` (server) OR `config.json` (local).
pub fn effective_settings(paths: &crate::paths::Paths, cfg: &crate::config::Config) -> HerdrSettings {
    crate::runner::RunnerConfig::load(paths).herdr.or(cfg.herdr)
}

// ---- the adapter (PLQ-543) -----------------------------------------------------------------------------

/// herdr as an [`ExternalWorkspace`]: discovery and handshakes, `terminal.list` / `agent.list`
/// import, export into herdr core (or the herdr TUI), pane reads. The live view (§17.8) is
/// [`crate::herdr_live`].
pub struct HerdrWorkspace {
    env: HerdrEnv,
    /// how exported terminals reach the daemon (None: this instance only reads)
    cmd: Option<AttachCommand>,
    exporter: Exporter,
    endpoints: Vec<HerdrEndpoint>,
    probes: Vec<EndpointProbe>,
    probed_at: Option<Instant>,
}

impl HerdrWorkspace {
    pub fn new(env: HerdrEnv, cmd: Option<AttachCommand>) -> Self {
        Self { env, cmd, exporter: Exporter::default(), endpoints: Vec::new(), probes: Vec::new(), probed_at: None }
    }

    /// what the last probe found, for `herdr.status`
    fn pass_report(&self, error: Option<String>) -> Pass {
        Pass {
            searched: if self.endpoints.is_empty() { self.env.searched() } else { Vec::new() },
            export_target: export_target(&self.endpoints).map(|t| t.name.clone()),
            endpoints: self.endpoints.clone(),
            probes: self.probes.clone(),
            exported: self.exporter.exported_count(),
            error,
        }
    }
}

impl ExternalWorkspace for HerdrWorkspace {
    fn id(&self) -> &'static str {
        ID
    }

    fn capabilities(&self) -> super::Capabilities {
        super::Capabilities { live: true, handoff: false }
    }

    async fn probe(&mut self) -> Probe {
        let endpoints = discover(&self.env);
        // handshake again when the endpoints change, a probe failed, or every 30 s
        let same = self.probes.len() == endpoints.len() && self.probes.iter().zip(&endpoints).all(|(p, e)| p.name == e.name && p.socket == e.socket);
        if !same || self.probes.iter().any(|p| !p.ok) || self.probed_at.is_none_or(|t| t.elapsed() >= PROBE_EVERY) {
            let mut probes = Vec::with_capacity(endpoints.len());
            for ep in &endpoints {
                probes.push(probe(ep, &SocketApi::for_endpoint(ep)).await);
            }
            self.probes = probes;
            self.probed_at = Some(Instant::now());
        }
        self.endpoints = endpoints;
        if self.endpoints.is_empty() {
            Probe { found: false, error: Some(not_found_message(&self.env)) }
        } else {
            Probe { found: true, error: None }
        }
    }

    async fn list(&mut self) -> ImportSnapshot {
        let apis: Vec<(HerdrEndpoint, SocketApi)> = self.endpoints.iter().map(|e| (e.clone(), SocketApi::for_endpoint(e))).collect();
        let mut snap = import_all(&apis).await;
        if self.endpoints.is_empty() {
            snap.error = Some(not_found_message(&self.env));
        }
        snap
    }

    fn can_export(&self) -> bool {
        self.cmd.is_some() && export_target(&self.endpoints).is_some()
    }

    async fn export(&mut self, sessions: &[ExportCandidate]) -> Result<usize, String> {
        let (Some(ep), Some(cmd)) = (export_target(&self.endpoints).cloned(), self.cmd.as_ref()) else { return Ok(0) };
        self.exporter.sync(ep.flavor, &SocketApi::for_endpoint(&ep), sessions, cmd).await
    }

    fn exported_count(&self) -> usize {
        self.exporter.exported_count()
    }

    async fn read(&self, id: &str, lines: Option<u32>) -> Result<String, String> {
        let (session, pane) = parse_local_id(id).ok_or_else(|| ResolveError::BadId.message())?;
        let ep = find_endpoint(&self.env, session).map_err(ResolveError::message)?;
        read_pane(ep.flavor, &SocketApi::for_endpoint(&ep), pane, lines).await
    }
}

/// Background loop of the daemon: import + export every 2 s while a direction is on.
pub async fn run(d: Arc<crate::daemon::Daemon>) {
    let mut stop = d.shutdown_signal();
    let mut wake = d.herdr.wake.subscribe();
    let cmd = AttachCommand { exe: d.self_exe.clone(), socket: d.paths.socket.clone(), state_dir: d.paths.state.clone() };
    let mut herdr = HerdrWorkspace::new(HerdrEnv::from_process(), Some(cmd));
    loop {
        let settings = d.herdr.settings();
        if settings.any() {
            let out = super::pass(&mut herdr, settings, || candidates(&d.list(None, None, None, false))).await;
            if let Some(snap) = out.snapshot {
                d.herdr.set_snapshot(snap);
            }
            d.herdr.record(herdr.pass_report(out.error));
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
        AttachCommand { exe: "/opt/hive/hive5-core".into(), socket: "/s/hive5-core.sock".into(), state_dir: "/s".into() }
    }

    fn cand(id: &str, name: &str) -> ExportCandidate {
        ExportCandidate { id: id.into(), name: name.into(), cwd: "/repo".into() }
    }

    fn ep(name: &str, flavor: Flavor) -> HerdrEndpoint {
        HerdrEndpoint { name: name.into(), socket: format!("/x/{name}").into(), default: name == "default" || name == "hc", flavor }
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
        assert_eq!(
            eps.iter().map(|e| (e.name.as_str(), e.default, e.flavor)).collect::<Vec<_>>(),
            vec![("default", true, Flavor::Legacy), ("work", false, Flavor::Legacy)]
        );
        // HOME fallback and nothing there
        let none = HerdrEnv { home: Some(dir.path().join("nohome")), ..Default::default() };
        assert!(discover(&none).is_empty());
        // explicit socket comes first, no duplicates
        let ov = HerdrEnv { socket_path: Some(cfg.join("herdr.sock")), xdg_config_home: Some(dir.path().into()), ..Default::default() };
        assert_eq!(discover(&ov).len(), 2);
    }

    /// The Herdr app's core lives in `~/.local/state/herdr-core/<session>/<session>.sock`, not in
    /// `~/.config/herdr`, where PR #25 looked (and found nothing on a machine running the app).
    #[test]
    fn discovery_finds_herdr_core_like_the_herdr_app_installs_it() {
        let home = tempfile::tempdir().unwrap();
        let state = home.path().join(".local/state/herdr-core");
        std::fs::create_dir_all(state.join("default")).unwrap();
        std::fs::create_dir_all(state.join("work")).unwrap();
        std::fs::create_dir_all(state.join("stale")).unwrap();
        std::fs::write(state.join("default/default.sock"), "").unwrap();
        std::fs::write(state.join("default/default.holder.c3f98d4e.sock"), "").unwrap(); // hc's holder, not an API socket
        std::fs::write(state.join("work/work.sock"), "").unwrap();
        // the user's ~/.config has no herdr folder at all
        let env = HerdrEnv { home: Some(home.path().into()), ..Default::default() };
        let eps = discover(&env);
        assert_eq!(
            eps.iter().map(|e| (e.name.as_str(), e.default, e.flavor, e.socket.file_name().unwrap().to_string_lossy().into_owned())).collect::<Vec<_>>(),
            vec![("hc", true, Flavor::Core, "default.sock".into()), ("hc-work", false, Flavor::Core, "work.sock".into())]
        );
        assert_eq!(export_target(&eps).unwrap().name, "hc");

        // XDG_STATE_HOME wins over HOME; HC_TERMINAL_SOCKET (inside an hc terminal) is the same socket: no duplicate
        let x = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(x.path().join("herdr-core/default")).unwrap();
        std::fs::write(x.path().join("herdr-core/default/default.sock"), "").unwrap();
        let env = HerdrEnv {
            home: Some(home.path().into()),
            xdg_state_home: Some(x.path().into()),
            hc_terminal_socket: Some(x.path().join("herdr-core/default/default.sock")),
            ..Default::default()
        };
        let eps = discover(&env);
        assert_eq!(eps.len(), 1, "{eps:?}");
        assert_eq!(eps[0].socket, x.path().join("herdr-core/default/default.sock"));

        // config.toml `socket = …` (hc's way around long paths) and HC_SOCKET
        let cfgdir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(cfgdir.path().join("herdr-core")).unwrap();
        let custom = cfgdir.path().join("my.sock");
        std::fs::write(&custom, "").unwrap();
        std::fs::write(
            cfgdir.path().join("herdr-core/config.toml"),
            format!("# hc\nnotes = false\nsocket = \"{}\"\n[templates]\nsocket = \"/nope\"\n", custom.display()),
        )
        .unwrap();
        let env = HerdrEnv { xdg_config_home: Some(cfgdir.path().into()), ..Default::default() };
        assert_eq!(discover(&env).iter().map(|e| (e.name.clone(), e.socket.clone())).collect::<Vec<_>>(), vec![("hc".to_string(), custom.clone())]);
        assert_eq!(config_socket("socket = '/a b/c.sock'"), Some("/a b/c.sock".into()));
        assert_eq!(config_socket("sockets = \"x\""), None);

        // hc and the herdr TUI side by side: hc gets the exports
        let both = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(both.path().join(".local/state/herdr-core/default")).unwrap();
        std::fs::write(both.path().join(".local/state/herdr-core/default/default.sock"), "").unwrap();
        std::fs::create_dir_all(both.path().join(".config/herdr")).unwrap();
        std::fs::write(both.path().join(".config/herdr/herdr.sock"), "").unwrap();
        let eps = discover(&HerdrEnv { home: Some(both.path().into()), ..Default::default() });
        assert_eq!(eps.iter().map(|e| (e.name.as_str(), e.flavor)).collect::<Vec<_>>(), vec![("hc", Flavor::Core), ("default", Flavor::Legacy)]);
        assert_eq!(export_target(&eps).unwrap().flavor, Flavor::Core);
    }

    #[test]
    fn not_found_names_the_paths() {
        let home = PathBuf::from("/Users/ala");
        let env = HerdrEnv { home: Some(home.clone()), ..Default::default() };
        let m = not_found_message(&env);
        let core = home.join(".local").join("state").join("herdr-core").join("default").join("default.sock");
        let legacy = home.join(".config").join("herdr").join("herdr.sock");
        assert!(m.contains(&core.display().to_string()), "{m}");
        assert!(m.contains(&legacy.display().to_string()), "{m}");
        #[cfg(unix)]
        assert!(m.contains("/Users/ala/.local/state/herdr-core/default/default.sock"), "{m}");
    }

    #[test]
    fn local_ids_roundtrip() {
        let id = local_id("default", "w1:p2");
        assert_eq!(id, "herdr:default:w1:p2");
        assert_eq!(parse_local_id(&id), Some(("default", "w1:p2")));
        assert_eq!(parse_local_id("herdr:hc:laptop/t10"), Some(("hc", "laptop/t10")));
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

    /// `terminal.list` as herdr-core 0.1.22 answers it (trimmed from a real answer).
    fn hc_list() -> Value {
        json!({"hidden_finished": 0, "machines": [{"name": "laptop", "state": "connected"}], "terminals": [
            {"address": "t5s", "argv": ["/bin/zsh", "-l"], "cwd": "/Users/ala", "state": "live", "status": null,
             "labels": {"herdr.space": "sp9ae4", "herdr.tab": "tbbf9e", "where": "hive / 1"}, "title": "ala@mac:~"},
            {"address": "t5t", "cwd": "/Users/ala", "state": "live", "foreground": {"argv": ["claude"], "cwd": "/Users/ala/repo", "name": "2.1.332", "pid": 8140},
             "labels": {"herdr.space": "sp9ae4", "herdr.tab": "tb8acc", "where": "hive / Claude Code"},
             "records": {"a1": {"app": "claude-code", "state": "working", "title": "P5"}},
             "reported": true, "status": {"app": "claude-code", "state": "working"}, "title": "macOS package", "turn": 29},
            {"address": "laptop/t10", "cwd": "/home/ala", "name": "claude-session-test", "state": "live", "status": {"app": "claude-code", "state": "idle", "title": "Test session"},
             "labels": {"herdr.space": "sp845c", "herdr.tab": "tb5ad4", "where": "agent / 1"}},
            {"address": "t7", "cwd": "/repo", "state": "live", "status": {"app": "hive5", "state": "blocked"},
             "labels": {"hive5": "1", "hive5.session": "s_1", "herdr.space": hc_space_id()}},
            {"address": "t8", "cwd": "/repo", "state": "finished", "status": {"app": "codex", "state": "error"}, "labels": {}},
            {"address": "t9", "cwd": "/repo", "state": "live", "status": {"app": "codex", "state": "error"}, "labels": {}},
        ]})
    }

    #[test]
    fn maps_hc_terminals_that_report_a_status() {
        let s = map_terminals("hc", &hc_list());
        assert_eq!(
            s.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["herdr:hc:t5t", "herdr:hc:laptop/t10", "herdr:hc:t9"],
            "shells, our own exports and finished ones are left out"
        );
        assert_eq!(s[0].agent.as_deref(), Some("claude-code"));
        assert_eq!(s[0].status, "working");
        assert_eq!(s[0].title.as_deref(), Some("hive / Claude Code"));
        assert_eq!(s[0].cwd.as_deref(), Some("/Users/ala/repo"));
        assert_eq!((s[0].workspace_id.as_str(), s[0].tab_id.as_str()), ("sp9ae4", "tb8acc"));
        assert_eq!(s[0].workspace, "hc");
        assert_eq!(s[0].herdr_session.as_deref(), Some("hc"), "older servers read herdrSession");
        assert_eq!(s[0].pane_id, "t5t");
        assert_eq!(s[1].title.as_deref(), Some("Test session"));
        assert_eq!(s[1].status, "idle");
        assert_eq!(s[2].status, "unknown");
        assert!(map_terminals("hc", &json!({})).is_empty());
    }

    #[tokio::test]
    async fn import_reports_availability() {
        let ok = Fake::new(|_, _| Ok(json!({"agents": [{"pane_id": "w1:p1", "agent_status": "blocked", "agent": "claude"}]})));
        let down = Fake::new(|_, _| Err("herdr unavailable".into()));
        let snap = import_all(&[(ep("default", Flavor::Legacy), ok), (ep("work", Flavor::Legacy), down)]).await;
        assert!(snap.available);
        assert_eq!(snap.sessions.len(), 1);
        assert_eq!(snap.sessions[0].status, "blocked");
        assert!(snap.error.is_none());
        let snap = import_all(&[(ep("default", Flavor::Legacy), Fake::new(|_, _| Err("herdr unavailable".into())))]).await;
        assert!(!snap.available);
        assert_eq!(snap.error.as_deref(), Some("herdr unavailable"));
        assert!(import_all::<Fake>(&[]).await == ImportSnapshot::default());
    }

    #[tokio::test]
    async fn import_from_hc_uses_terminal_list() {
        let hc = Fake::new(|m, _| match m {
            "terminal.list" => Ok(hc_list()),
            // what a herdr-core answers to the herdr TUI's method (PR #25 sent only this)
            _ => Err("herdr agent.list: unknown_method (unknown method \"agent.list\")".into()),
        });
        let snap = import_all(&[(ep("hc", Flavor::Core), hc)]).await;
        assert!(snap.available, "{snap:?}");
        assert_eq!(snap.sessions.len(), 3);
    }

    #[tokio::test]
    async fn probe_reads_hc_version_and_generation() {
        let ok = Fake::new(|m, p| match m {
            "hello" if p["generation"] == 1 => {
                Ok(json!({"generation": 1, "version": "0.1.22", "core": {"id": "x", "name": "mac"}, "framed": false, "methods": [], "features": []}))
            }
            _ => Err("unexpected".into()),
        });
        let p = probe(&ep("hc", Flavor::Core), &ok).await;
        assert!(p.ok);
        assert_eq!(p.version.as_deref(), Some("0.1.22"));
        let newer = Fake::new(|_, _| Err("herdr hello: unsupported_generation (protocol generation 1 not supported)".into()));
        let p = probe(&ep("hc", Flavor::Core), &newer).await;
        assert!(!p.ok);
        assert!(p.error.unwrap().contains("protocol generation"));
        let legacy = Fake::new(|m, _| if m == "workspace.list" { Ok(json!({"workspaces": []})) } else { Err("x".into()) });
        assert!(probe(&ep("default", Flavor::Legacy), &legacy).await.ok);
    }

    #[tokio::test]
    async fn export_to_hc_runs_a_labelled_terminal_once() {
        let fake = Fake::new(|m, _| match m {
            "terminal.list" => Ok(
                json!({"terminals": [{"address": "t3", "state": "live", "labels": {"hive5": "1", "hive5.session": "s_old"}}], "machines": [], "hidden_finished": 0}),
            ),
            "terminal.run" => Ok(json!({"address": "t4", "state": "live"})),
            _ => Err("unexpected".into()),
        });
        let mut ex = Exporter::default();
        let n = ex.sync(Flavor::Core, &fake, &[cand("s_old", "old"), cand("s_1", "Agent A")], &cmd()).await.unwrap();
        assert_eq!(n, 1, "s_old already has a terminal (daemon restart)");
        let calls = fake.calls();
        assert_eq!(calls[0], ("terminal.list".to_string(), json!({"labels": {"hive5": "1"}})));
        let run = calls.iter().find(|(m, _)| m == "terminal.run").unwrap();
        assert_eq!(run.1["argv"], json!(["/opt/hive/hive5-core", "attach", "s_1", "--control"]));
        assert_eq!(run.1["cwd"], "/repo");
        assert_eq!(run.1["env"]["HIVE5_CORE_SOCKET"], "/s/hive5-core.sock");
        assert_eq!(run.1["labels"], json!({"hive5": "1", "hive5.session": "s_1", "herdr.space": hc_space_id()}));
        assert_eq!((run.1["no_parent"].clone(), run.1["rm"].clone(), run.1["no_notify"].clone()), (json!(true), json!(true), json!(true)));
        assert_eq!(hc_space_id().len(), 34);
        // second pass: nothing new, nothing called
        assert_eq!(ex.sync(Flavor::Core, &fake, &[cand("s_old", "old"), cand("s_1", "Agent A")], &cmd()).await.unwrap(), 0);
        assert_eq!(fake.methods().iter().filter(|m| *m == "terminal.run").count(), 1);
        // a failed run is retried next pass
        let failing = Fake::new(|m, _| if m == "terminal.list" { Ok(json!({"terminals": []})) } else { Err("herdr terminal.run: spawn_failed".into()) });
        let mut ex = Exporter::default();
        assert!(ex.sync(Flavor::Core, &failing, &[cand("s_1", "a")], &cmd()).await.is_err());
        assert_eq!(ex.exported_count(), 0);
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
        let n = ex.sync(Flavor::Legacy, &fake, &[cand("s_1", "Agent A")], &cmd()).await.unwrap();
        assert_eq!(n, 1);
        let calls = fake.calls();
        let apply = calls.iter().find(|(m, _)| m == "layout.apply").unwrap();
        assert_eq!(apply.1["tab_id"], "w9:t1");
        assert!(apply.1.get("workspace_id").is_none());
        assert_eq!(apply.1["focus"], false);
        assert_eq!(apply.1["tab_label"], "Agent A");
        assert_eq!(apply.1["root"]["command"], json!(["/opt/hive/hive5-core", "attach", "s_1", "--control"]));
        assert_eq!(apply.1["root"]["env"]["HIVE5_CORE_SOCKET"], "/s/hive5-core.sock");
        // second pass: nothing new
        assert_eq!(ex.sync(Flavor::Legacy, &fake, &[cand("s_1", "Agent A")], &cmd()).await.unwrap(), 0);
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
        let n = ex.sync(Flavor::Legacy, &fake, &[cand("s_old", "old"), cand("s_new", "new")], &cmd()).await.unwrap();
        assert_eq!(n, 1);
        let calls = fake.calls();
        assert!(!calls.iter().any(|(m, _)| m == "workspace.create"));
        let applies: Vec<&Value> = calls.iter().filter(|(m, _)| m == "layout.apply").map(|(_, p)| p).collect();
        assert_eq!(applies.len(), 1);
        assert_eq!(applies[0]["workspace_id"], "w3");
        assert_eq!(applies[0]["root"]["command"][2], "s_new");
        assert_eq!(ex.exported_count(), 2);
        // sessions that ended are forgotten
        ex.sync(Flavor::Legacy, &fake, &[], &cmd()).await.unwrap();
        assert_eq!(ex.exported_count(), 0);
    }

    #[tokio::test]
    async fn export_surfaces_herdr_errors() {
        let fake = Fake::new(|m, _| match m {
            "agent.list" => Ok(json!({"agents": []})),
            "workspace.list" => Ok(json!({"workspaces": [{"workspace_id": "w3", "label": "Hive5"}]})),
            "layout.apply" => Err("herdr layout.apply: not_found (workspace w3 not found)".into()),
            _ => Err("unexpected".into()),
        });
        let mut ex = Exporter::default();
        assert!(ex.sync(Flavor::Legacy, &fake, &[cand("s_1", "a")], &cmd()).await.is_err());
        assert_eq!(ex.exported_count(), 0, "failed export is retried next pass");
    }

    #[test]
    fn report_arguments() {
        let r = PaneReporter { bin: "/usr/local/bin/herdr".into(), pane_id: "w1:p3".into(), resume: false };
        let a = r.report_args("s_1", "blocked", Some("Approval:\nBash rm -rf"), 42);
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
                "Approval: Bash rm -rf"
            ]
        );
        let with_resume = PaneReporter { resume: true, ..r.clone() }.report_args("s_1", "done", None, 43);
        assert_eq!(with_resume[8], "idle");
        assert_eq!(&with_resume[with_resume.len() - 5..], &["--", "hive5-core", "attach", "s_1", "--control"]);
        assert_eq!(r.release_args(44), vec!["pane", "release-agent", "w1:p3", "--source", "hive5", "--agent", "Hive5", "--seq", "44"]);
        assert_eq!(herdr_state("error"), "idle");
        assert_eq!(herdr_state("working"), "working");
        let a = next_seq();
        assert!(next_seq() > a);
    }

    /// Format checked against herdr-core 0.1.22: plain `key=value` pairs split by `:`, title and
    /// msg base64 (a plain-text title makes hc drop the whole report).
    #[test]
    fn osc_7501_reports() {
        assert_eq!(osc_report("working", None, None), b"\x1b]7501;state=working:app=hive5\x07".to_vec());
        assert_eq!(
            osc_report("blocked", Some("Agent Ali"), Some("Approval: Bash")),
            b"\x1b]7501;state=blocked:app=hive5:title=QWdlbnQgQWxp:msg=QXBwcm92YWw6IEJhc2g=:kind=permission\x07".to_vec()
        );
        assert_eq!(hc_state("done"), "done");
        assert_eq!(hc_state("error"), "error");
        assert_eq!(hc_state("whatever"), "idle");
        assert_eq!(osc_title("a\nb"), b"\x1b]2;a b\x07".to_vec());
    }

    #[test]
    fn output_gate_never_splits_sequences() {
        let mut g = OutputGate::default();
        assert!(g.safe());
        g.feed(b"hello \x1b[3");
        assert!(!g.safe(), "inside a CSI");
        g.feed(b"1m red");
        assert!(g.safe());
        g.feed(b"\x1b]0;title");
        assert!(!g.safe(), "inside an OSC");
        g.feed(b"\x1b");
        assert!(!g.safe());
        g.feed(b"\\");
        assert!(g.safe(), "ST ends it");
        g.feed("zażół".as_bytes());
        assert!(g.safe());
        g.feed(&"ż".as_bytes()[..1]);
        assert!(!g.safe(), "half a UTF-8 character");
        g.feed(&"ż".as_bytes()[1..]);
        assert!(g.safe());
        g.feed(b"\x1b(");
        assert!(!g.safe());
        g.feed(b"B");
        assert!(g.safe());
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
        let api = SocketApi::new(&sock, Flavor::Legacy);
        assert_eq!(read_pane(Flavor::Legacy, &api, "w1:p1", Some(9999)).await.unwrap(), "hello\nworld");
        let err = api.call("bogus", json!({})).await.unwrap_err();
        assert!(err.contains("unknown_method") && err.contains("nope"), "{err}");
        let gone = SocketApi::new(dir.path().join("missing.sock"), Flavor::Legacy).call("ping", json!({})).await.unwrap_err();
        assert!(gone.contains("unavailable"), "{gone}");
    }

    /// hc speaks JSON-RPC 2.0: numeric ids, numeric error codes with `data.kind`.
    #[cfg(unix)]
    #[tokio::test]
    async fn socket_client_talks_hc_json_rpc() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("hc.sock");
        let listener = tokio::net::UnixListener::bind(&sock).unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((s, _)) = listener.accept().await else { break };
                tokio::spawn(async move {
                    let (r, mut w) = s.into_split();
                    let mut lines = BufReader::new(r).lines();
                    while let Ok(Some(l)) = lines.next_line().await {
                        let req: Value = serde_json::from_str(&l).unwrap();
                        assert_eq!(req["jsonrpc"], "2.0");
                        assert!(req["id"].is_u64(), "{req}");
                        let id = req["id"].clone();
                        let _ = w.write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"event\",\"params\":{}}\n").await;
                        let resp = match req["method"].as_str() {
                            Some("terminal.read") => {
                                json!({"jsonrpc": "2.0", "id": id, "result": {"complete": true, "how": "history", "text": "hello-bar\n/tmp"}})
                            }
                            _ => {
                                json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "data": {"hint": "see `hc schema`", "kind": "unknown_method"}, "message": "unknown method \"agent.list\""}})
                            }
                        };
                        let _ = w.write_all(format!("{resp}\n").as_bytes()).await;
                    }
                });
            }
        });
        let api = SocketApi::new(&sock, Flavor::Core);
        assert_eq!(read_pane(Flavor::Core, &api, "t14", None).await.unwrap(), "hello-bar\n/tmp");
        let err = api.call("agent.list", json!({})).await.unwrap_err();
        assert!(err.contains("unknown_method") && err.contains("agent.list"), "{err}");
    }
}
