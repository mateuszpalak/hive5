//! Hive5 Core sidecar (docs/HIVE5-CORE.md §12): the bundled `hive5-core` daemon runs the user's
//! agent sessions locally (own Claude login and limits, local repositories) and (when the user
//! shares this device) executes Hive5 runs as a device runner.
//!
//! - On start the app reuses a running daemon (socket answers `server.hello` with a version ≥
//!   the bundled one) or spawns `hive5-core daemon --runner` (it daemonizes and keeps running after
//!   the app quits unless "Keep running in the background after closing the app" is off → `server.stop {drain}`).
//! - One JSON-RPC connection (NDJSON over the unix socket / named pipe) with a subscription to
//!   all events; events reach the web UI as `core://event`, terminal bytes as
//!   `core://terminal-output`, connection changes as `core://state`.
//! - The device token lives in the OS keychain (`runner.deviceToken`) and is handed to the daemon
//!   with `runner.configure`.
//! - The webview never names a daemon method (PLQ-423): each method it needs has its own typed
//!   Tauri command (`commands.rs`), and the connection only sends [`Method`]s, the allow-list of
//!   everything this app ever asks the daemon.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, Mutex};

use crate::error::{CommandError, CommandResult};
use crate::ipc::{
    ApprovalDecision, AttachMode, CoreAttachment, CoreInfo, CoreRunnerInfo, CoreSettings, DeviceHerdrSettings, LocalClaudeStatus, LocalCoreSession,
    LocalHerdrStatus, RunnerConfigureInput, TerminalStartInput,
};

const PROTOCOL: u64 = 1;
const CLIENT_NAME: &str = "hive-desktop";
const TOKEN_KEY: &str = "runner.deviceToken";
const SETTINGS_FILE: &str = "core-settings.json";
const MAX_LINE: usize = 8 * 1024 * 1024;
const CONNECTION_LOST: &str = "The connection to Hive5 Core was lost";

/// Bounds on what the webview may pass through to the daemon.
const MAX_ID_LEN: usize = 128;
const MAX_TERMINAL_INPUT: usize = 64 * 1024;

/// Every daemon method this app sends: the allow-list (HIVE5-CORE.md §12). The webview reaches
/// only the ones a command in `commands.rs` wraps; `runner.configure` (device token from the
/// keychain), `session.start` (terminal only, the webview never picks the command) and
/// `server.stop` are sent by Rust code with parameters Rust builds itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    ServerHello,
    ServerStop,
    EventsSubscribe,
    SessionList,
    SessionStart,
    SessionRead,
    SessionAttach,
    SessionDetach,
    SessionApprove,
    TerminalInput,
    TerminalResize,
    RunnerStatus,
    RunnerConfigure,
    RunnerDisable,
    HerdrStatus,
    HerdrConfigure,
    ProvidersReport,
}

impl Method {
    #[cfg(test)]
    pub const ALL: [Method; 17] = [
        Method::ServerHello,
        Method::ServerStop,
        Method::EventsSubscribe,
        Method::SessionList,
        Method::SessionStart,
        Method::SessionRead,
        Method::SessionAttach,
        Method::SessionDetach,
        Method::SessionApprove,
        Method::TerminalInput,
        Method::TerminalResize,
        Method::RunnerStatus,
        Method::RunnerConfigure,
        Method::RunnerDisable,
        Method::HerdrStatus,
        Method::HerdrConfigure,
        Method::ProvidersReport,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Method::ServerHello => "server.hello",
            Method::ServerStop => "server.stop",
            Method::EventsSubscribe => "events.subscribe",
            Method::SessionList => "session.list",
            Method::SessionStart => "session.start",
            Method::SessionRead => "session.read",
            Method::SessionAttach => "session.attach",
            Method::SessionDetach => "session.detach",
            Method::SessionApprove => "session.approve",
            Method::TerminalInput => "terminal.input",
            Method::TerminalResize => "terminal.resize",
            Method::RunnerStatus => "runner.status",
            Method::RunnerConfigure => "runner.configure",
            Method::RunnerDisable => "runner.disable",
            Method::HerdrStatus => "herdr.status",
            Method::HerdrConfigure => "herdr.configure",
            Method::ProvidersReport => "providers.report",
        }
    }

    fn timeout(self) -> Duration {
        match self {
            Method::ServerHello => Duration::from_secs(5),
            Method::EventsSubscribe => Duration::from_secs(10),
            Method::ServerStop => Duration::from_secs(90),
            _ => Duration::from_secs(30),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// paths (same rules as `defaultSocketPath` in packages/hive5-core-client)
// ---------------------------------------------------------------------------------------------

fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

fn home_dir() -> PathBuf {
    env_nonempty("HOME").or_else(|| env_nonempty("USERPROFILE")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

pub fn default_state_dir() -> PathBuf {
    if let Some(d) = env_nonempty("HIVE5_CORE_STATE_DIR") {
        return PathBuf::from(d);
    }
    if cfg!(windows) {
        let base = env_nonempty("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| home_dir().join("AppData").join("Local"));
        return base.join("hive5-core");
    }
    if cfg!(target_os = "macos") {
        return home_dir().join("Library").join("Application Support").join("hive5-core");
    }
    env_nonempty("XDG_STATE_HOME").map(PathBuf::from).unwrap_or_else(|| home_dir().join(".local").join("state")).join("hive5-core")
}

pub fn default_socket_path() -> PathBuf {
    if let Some(s) = env_nonempty("HIVE5_CORE_SOCKET") {
        return PathBuf::from(s);
    }
    if cfg!(windows) {
        let user = env_nonempty("USERNAME").unwrap_or_else(|| "user".into());
        return PathBuf::from(format!(r"\\.\pipe\hive5-core-{user}"));
    }
    if cfg!(target_os = "linux") && env_nonempty("HIVE5_CORE_STATE_DIR").is_none() {
        if let Some(rt) = env_nonempty("XDG_RUNTIME_DIR") {
            return PathBuf::from(rt).join("hive5-core").join("hive5-core.sock");
        }
    }
    default_state_dir().join("run").join("hive5-core.sock")
}

/// Directories where CLIs like `claude` live but which GUI apps (macOS Finder launch) lack on PATH.
fn extra_bin_dirs() -> Vec<PathBuf> {
    let h = home_dir();
    let mut v = vec![h.join(".local").join("bin"), h.join(".claude").join("local"), h.join(".npm-global").join("bin"), h.join(".bun").join("bin")];
    if cfg!(target_os = "macos") {
        v.push(PathBuf::from("/opt/homebrew/bin"));
    }
    if cfg!(unix) {
        v.push(PathBuf::from("/usr/local/bin"));
    }
    if cfg!(windows) {
        if let Some(a) = env_nonempty("APPDATA") {
            v.push(PathBuf::from(a).join("npm"));
        }
    }
    v
}

/// PATH for the daemon and the claude CLI: the app's PATH plus the usual install locations.
pub fn augmented_path() -> String {
    let sep = if cfg!(windows) { ";" } else { ":" };
    let mut parts: Vec<String> = std::env::var("PATH").unwrap_or_default().split(sep).filter(|s| !s.is_empty()).map(String::from).collect();
    for d in extra_bin_dirs() {
        let s = d.to_string_lossy().into_owned();
        if !parts.contains(&s) {
            parts.push(s);
        }
    }
    parts.join(sep)
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let sep = if cfg!(windows) { ';' } else { ':' };
    let exts: Vec<&str> = if cfg!(windows) { vec![".exe", ".cmd", ".bat", ""] } else { vec![""] };
    for dir in augmented_path().split(sep) {
        for ext in &exts {
            let p = Path::new(dir).join(format!("{name}{ext}"));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// The bundled sidecar (next to the app executable), then $HIVE5_CORE_BIN, then PATH.
pub fn sidecar_path() -> Option<PathBuf> {
    if let Some(p) = env_nonempty("HIVE5_CORE_BIN").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(p);
    }
    let exe_name = if cfg!(windows) { "hive5-core.exe" } else { "hive5-core" };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join(exe_name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    find_on_path("hive5-core")
}

pub fn claude_path() -> Option<PathBuf> {
    env_nonempty("HIVE_CLAUDE_BIN").map(PathBuf::from).filter(|p| p.is_file()).or_else(|| find_on_path("claude"))
}

/// "hive5-core 0.2.0 (protocol 1)" → (0, 2, 0)
pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let token = text.split_whitespace().find(|t| t.chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    let core = token.split(['-', '+']).next()?;
    let mut it = core.split('.').map(|p| p.parse::<u64>().ok());
    Some((it.next()??, it.next().flatten().unwrap_or(0), it.next().flatten().unwrap_or(0)))
}

// ---------------------------------------------------------------------------------------------
// settings (keep the daemon running after the app quits)
// ---------------------------------------------------------------------------------------------

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(SETTINGS_FILE))
}

pub fn load_settings(app: &AppHandle) -> CoreSettings {
    settings_path(app).and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save_settings(app: &AppHandle, s: &CoreSettings) -> CommandResult<()> {
    let path = settings_path(app).ok_or_else(|| CommandError::io("no app config directory"))?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(s).map_err(|e| CommandError::io(e.to_string()))?)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// JSON-RPC connection
// ---------------------------------------------------------------------------------------------

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<CommandResult<Value>>>>>;

pub struct Conn {
    tx: mpsc::UnboundedSender<String>,
    pending: Pending,
    next_id: AtomicU64,
    hello: Value,
    alive: Arc<AtomicBool>,
}

impl Conn {
    async fn call(&self, method: Method, params: Value) -> CommandResult<Value> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err(CommandError::core_unavailable(CONNECTION_LOST));
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (otx, orx) = oneshot::channel();
        self.pending.lock().await.insert(id, otx);
        let name = method.as_str();
        let msg = if params.is_null() {
            json!({"jsonrpc": "2.0", "id": id, "method": name})
        } else {
            json!({"jsonrpc": "2.0", "id": id, "method": name, "params": params})
        };
        if self.tx.send(format!("{msg}\n")).is_err() {
            self.pending.lock().await.remove(&id);
            return Err(CommandError::core_unavailable(CONNECTION_LOST));
        }
        match tokio::time::timeout(method.timeout(), orx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err(CommandError::core_unavailable(CONNECTION_LOST)),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(CommandError::timeout(format!("{name}: timed out")))
            }
        }
    }
}

#[cfg(unix)]
async fn open_stream(socket: &Path) -> std::io::Result<(Box<dyn tokio::io::AsyncRead + Send + Unpin>, Box<dyn tokio::io::AsyncWrite + Send + Unpin>)> {
    let s = tokio::net::UnixStream::connect(socket).await?;
    let (r, w) = s.into_split();
    Ok((Box::new(r), Box::new(w)))
}

#[cfg(windows)]
async fn open_stream(socket: &Path) -> std::io::Result<(Box<dyn tokio::io::AsyncRead + Send + Unpin>, Box<dyn tokio::io::AsyncWrite + Send + Unpin>)> {
    // ERROR_PIPE_BUSY (231): every pipe instance is taken right now; retry briefly
    let mut attempt = 0;
    let c = loop {
        match tokio::net::windows::named_pipe::ClientOptions::new().open(socket) {
            Ok(c) => break c,
            Err(e) if e.raw_os_error() == Some(231) && attempt < 40 => {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Err(e) => return Err(e),
        }
    };
    let (r, w) = tokio::io::split(c);
    Ok((Box::new(r), Box::new(w)))
}

/// Open a connection, say hello, subscribe to all events and forward them to the webview.
async fn connect(app: &AppHandle, socket: &Path) -> Result<Conn, String> {
    let (reader, mut writer) = open_stream(socket).await.map_err(|e| e.to_string())?;
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let alive = Arc::new(AtomicBool::new(true));

    tauri::async_runtime::spawn({
        let alive = alive.clone();
        async move {
            while let Some(line) = rx.recv().await {
                if writer.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
            }
            alive.store(false, Ordering::SeqCst);
        }
    });

    tauri::async_runtime::spawn({
        let pending = pending.clone();
        let alive = alive.clone();
        let app = app.clone();
        async move {
            let mut lines = BufReader::with_capacity(64 * 1024, reader);
            let mut buf = String::new();
            loop {
                buf.clear();
                match lines.read_line(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) if n > MAX_LINE => break,
                    Ok(_) => {}
                }
                let Ok(msg) = serde_json::from_str::<Value>(buf.trim_end()) else { continue };
                match msg.get("id").and_then(Value::as_u64) {
                    Some(id) if msg.get("method").is_none() => {
                        if let Some(tx) = pending.lock().await.remove(&id) {
                            let res = match msg.get("error") {
                                Some(e) => Err(CommandError::from_rpc(e)),
                                None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
                            };
                            let _ = tx.send(res);
                        }
                    }
                    _ => forward_notification(&app, &msg),
                }
            }
            alive.store(false, Ordering::SeqCst);
            for (_, tx) in pending.lock().await.drain() {
                let _ = tx.send(Err(CommandError::core_unavailable(CONNECTION_LOST)));
            }
            let _ = app.emit("core://state", json!({"connected": false}));
        }
    });

    let conn = Conn { tx, pending, next_id: AtomicU64::new(1), hello: Value::Null, alive };
    let hello = conn
        .call(Method::ServerHello, json!({"client": {"name": CLIENT_NAME, "version": env!("CARGO_PKG_VERSION")}, "protocol": PROTOCOL}))
        .await
        .map_err(|e| e.message().to_string())?;
    if hello.get("protocol").and_then(Value::as_u64) != Some(PROTOCOL) {
        return Err("Incompatible Hive5 Core protocol version".into());
    }
    let conn = Conn { hello, ..conn };
    // live events for the UI (devices panel, local sessions, approvals)
    conn.call(Method::EventsSubscribe, json!({})).await.map_err(|e| e.message().to_string())?;
    Ok(conn)
}

fn forward_notification(app: &AppHandle, msg: &Value) {
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    match msg.get("method").and_then(Value::as_str) {
        Some("event") => {
            if let Some(e) = params.get("event") {
                let _ = app.emit("core://event", e.clone());
            }
        }
        Some("terminal.output") => {
            let _ = app.emit("core://terminal-output", params);
        }
        Some("session.detached") => {
            let _ = app.emit("core://detached", params);
        }
        _ => {}
    }
}

/// Decode a daemon reply into the type the UI expects; a mismatch is a protocol error, not a
/// silently half-filled object.
fn decode<T: DeserializeOwned>(method: Method, value: Value) -> CommandResult<T> {
    serde_json::from_value(value).map_err(|e| CommandError::protocol(format!("Unexpected Hive5 Core response to {}: {e}", method.as_str())))
}

// ---------------------------------------------------------------------------------------------
// manager
// ---------------------------------------------------------------------------------------------

#[derive(Default)]
pub struct CoreManager {
    conn: Mutex<Option<Arc<Conn>>>,
    last_error: Mutex<Option<String>>,
    starting: Mutex<()>,
}

impl CoreManager {
    async fn current(&self) -> Option<Arc<Conn>> {
        let guard = self.conn.lock().await;
        guard.as_ref().filter(|c| c.alive.load(Ordering::SeqCst)).cloned()
    }

    pub async fn info(&self, app: &AppHandle) -> CoreInfo {
        let conn = self.current().await;
        CoreInfo {
            installed: sidecar_path().is_some(),
            connected: conn.is_some(),
            socket: default_socket_path().to_string_lossy().into_owned(),
            state_dir: default_state_dir().to_string_lossy().into_owned(),
            sidecar: sidecar_path().map(|p| p.to_string_lossy().into_owned()),
            version: conn.as_ref().and_then(|c| c.hello.get("version").and_then(Value::as_str).map(String::from)),
            daemon_id: conn.as_ref().and_then(|c| c.hello.get("daemonId").and_then(Value::as_str).map(String::from)),
            error: self.last_error.lock().await.clone(),
            settings: load_settings(app),
        }
    }

    /// Connect to a running daemon or start the bundled one.
    pub async fn ensure(&self, app: &AppHandle) -> CommandResult<Arc<Conn>> {
        if let Some(c) = self.current().await {
            return Ok(c);
        }
        let _starting = self.starting.lock().await;
        if let Some(c) = self.current().await {
            return Ok(c);
        }
        let socket = default_socket_path();
        let bundled = sidecar_path();
        let bundled_version = bundled.as_deref().and_then(binary_version);
        let result = async {
            if let Ok(conn) = connect(app, &socket).await {
                let running = conn.hello.get("version").and_then(Value::as_str).and_then(parse_version);
                match (running, bundled_version) {
                    (Some(r), Some(b)) if r < b => {
                        // older daemon (app was updated): drain it and start the bundled one
                        log::info!("hive5-core {r:?} is older than the bundled {b:?}, upgrading");
                        let _ = conn.call(Method::ServerStop, json!({"drain": true, "timeoutSec": 60})).await;
                        tokio::time::sleep(Duration::from_millis(500)).await;
                    }
                    _ => return Ok(conn),
                }
            }
            let bin = bundled.clone().ok_or("The app has no hive5-core program: install the current version of Hive5")?;
            spawn_daemon(&bin)?;
            let mut last = String::new();
            for _ in 0..50 {
                tokio::time::sleep(Duration::from_millis(200)).await;
                match connect(app, &socket).await {
                    Ok(c) => return Ok(c),
                    Err(e) => last = e,
                }
            }
            Err(format!("Hive5 Core did not start ({last})"))
        }
        .await;
        match result {
            Ok(conn) => {
                let conn = Arc::new(conn);
                *self.conn.lock().await = Some(conn.clone());
                *self.last_error.lock().await = None;
                let _ = app.emit("core://state", json!({"connected": true}));
                Ok(conn)
            }
            Err(e) => {
                *self.last_error.lock().await = Some(e.clone());
                Err(CommandError::core_unavailable(e))
            }
        }
    }

    /// One allow-listed daemon call, connecting first when needed.
    async fn call(&self, app: &AppHandle, method: Method, params: Value) -> CommandResult<Value> {
        let conn = self.ensure(app).await?;
        conn.call(method, params).await
    }

    /// Stop the daemon (drain = let running turns finish first).
    pub async fn stop(&self, drain: bool) -> CommandResult<()> {
        let Some(conn) = self.current().await else { return Ok(()) };
        conn.call(Method::ServerStop, json!({"drain": drain, "timeoutSec": 60})).await?;
        *self.conn.lock().await = None;
        Ok(())
    }

    pub async fn disconnect(&self) {
        *self.conn.lock().await = None;
    }
}

fn binary_version(bin: &Path) -> Option<(u64, u64, u64)> {
    let out = std::process::Command::new(bin).arg("--version").output().ok()?;
    parse_version(&String::from_utf8_lossy(&out.stdout))
}

/// `hive5-core daemon --runner`: it detaches itself and outlives the app.
fn spawn_daemon(bin: &Path) -> Result<(), String> {
    let mut cmd = std::process::Command::new(bin);
    cmd.args(["daemon", "--runner"])
        .env("PATH", augmented_path())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if let Some(claude) = claude_path() {
        cmd.env("HIVE5_CORE_CLAUDE_PATH", claude);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Could not start hive5-core: {e}"))?;
    // unix: the parent exits right after daemonizing; reap it
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// local Claude Code login (`claude auth status --json`)
// ---------------------------------------------------------------------------------------------

pub fn parse_claude_status(raw: &str) -> Result<LocalClaudeStatus, String> {
    let v: Value = serde_json::from_str(raw.trim()).map_err(|e| format!("Unexpected response of claude auth status: {e}"))?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    Ok(LocalClaudeStatus {
        installed: true,
        logged_in: v.get("loggedIn").and_then(Value::as_bool).unwrap_or(false),
        email: s("email"),
        plan: s("subscriptionType").or_else(|| s("planTier")),
        organization: s("orgName"),
        auth_method: s("authMethod"),
        ..Default::default()
    })
}

pub async fn claude_status() -> LocalClaudeStatus {
    let Some(bin) = claude_path() else {
        return LocalClaudeStatus {
            error: Some("Claude Code CLI (claude) not found: install it with npm install -g @anthropic-ai/claude-code".into()),
            ..Default::default()
        };
    };
    let path = Some(bin.to_string_lossy().into_owned());
    let run = |args: &'static [&'static str]| {
        let bin = bin.clone();
        async move {
            let mut cmd = tokio::process::Command::new(&bin);
            cmd.args(args).env("PATH", augmented_path()).stdin(std::process::Stdio::null()).kill_on_drop(true);
            tokio::time::timeout(Duration::from_secs(20), cmd.output()).await
        }
    };
    let version = match run(&["--version"]).await {
        Ok(Ok(o)) => String::from_utf8_lossy(&o.stdout).split_whitespace().next().map(String::from),
        _ => None,
    };
    match run(&["auth", "status", "--json"]).await {
        Ok(Ok(out)) => match parse_claude_status(&String::from_utf8_lossy(&out.stdout)) {
            Ok(s) => LocalClaudeStatus { path, version, ..s },
            Err(e) => LocalClaudeStatus { installed: true, path, version, error: Some(e), ..Default::default() },
        },
        Ok(Err(e)) => LocalClaudeStatus { installed: true, path, version, error: Some(e.to_string()), ..Default::default() },
        Err(_) => {
            LocalClaudeStatus { installed: true, path, version, error: Some("claude auth status did not answer within 20 s".into()), ..Default::default() }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// "Log in to Claude" on this computer (PLQ-587, PLQ-581 4b)
// ---------------------------------------------------------------------------------------------

/// The only argv `claude_login` runs: the webview passes nothing (no generic shell channel).
pub const CLAUDE_LOGIN_ARGS: [&str; 2] = ["auth", "login"];
/// How long the browser sign-in may take before the CLI is stopped.
pub const CLAUDE_LOGIN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
pub const CLAUDE_MISSING: &str = "Claude Code CLI (claude) not found: install it with npm install -g @anthropic-ai/claude-code";
/// Output kept for an error message (the tail of stdout + stderr).
const LOGIN_OUTPUT_TAIL: usize = 4096;

/// Stops the running login (`claude_login_cancel`); `Some` while one runs, so there is at most one.
static CLAUDE_LOGIN: std::sync::Mutex<Option<(u64, oneshot::Sender<()>)>> = std::sync::Mutex::new(None);
static CLAUDE_LOGIN_ID: AtomicU64 = AtomicU64::new(0);

/// Run `claude auth login` of this computer: the CLI opens the system browser and waits for the
/// sign-in. Credentials stay where the CLI keeps them (D60); nothing of them passes through here.
pub async fn claude_login() -> CommandResult<()> {
    let bin = claude_path().ok_or_else(|| CommandError::io(CLAUDE_MISSING))?;
    let (tx, rx) = oneshot::channel();
    let id = CLAUDE_LOGIN_ID.fetch_add(1, Ordering::SeqCst);
    {
        let mut slot = CLAUDE_LOGIN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if slot.as_ref().is_some_and(|(_, s)| !s.is_closed()) {
            return Err(CommandError::not_allowed("A Claude login is already running"));
        }
        *slot = Some((id, tx));
    }
    let result = run_claude_login(&bin, CLAUDE_LOGIN_TIMEOUT, rx).await;
    let mut slot = CLAUDE_LOGIN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if slot.as_ref().is_some_and(|(mine, _)| *mine == id) {
        *slot = None;
    }
    result
}

/// Stop a running `claude_login` (the CLI is killed); false when none runs.
pub fn claude_login_cancel() -> bool {
    match CLAUDE_LOGIN.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take() {
        Some((_, tx)) => tx.send(()).is_ok(),
        None => false,
    }
}

/// One `claude auth login` with a deadline and a cancel signal; the child is killed when either
/// fires. Output is read only for the error message (its last line, without URLs).
pub async fn run_claude_login(bin: &Path, limit: Duration, cancel: oneshot::Receiver<()>) -> CommandResult<()> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(CLAUDE_LOGIN_ARGS).env("PATH", augmented_path()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| CommandError::io(format!("Could not start claude auth login: {e}")))?;
    // read both pipes in the background: the browser the CLI opens may inherit them and keep them
    // open, so the exit of the CLI, not the end of its output, ends the wait
    let tail = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    let readers: Vec<_> =
        [child.stdout.take().map(|o| Box::new(o) as Box<dyn tokio::io::AsyncRead + Unpin + Send>), child.stderr.take().map(|e| Box::new(e) as _)]
            .into_iter()
            .flatten()
            .map(|mut pipe| {
                let tail = tail.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    while let Ok(n) = pipe.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        let mut t = tail.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                        t.extend_from_slice(&buf[..n]);
                        let excess = t.len().saturating_sub(LOGIN_OUTPUT_TAIL);
                        t.drain(..excess);
                    }
                })
            })
            .collect();
    let outcome = tokio::select! {
        r = tokio::time::timeout(limit, child.wait()) => match r {
            Ok(Ok(status)) if status.success() => Ok(()),
            Ok(Ok(status)) => Err(status.code()),
            Ok(Err(e)) => return Err(CommandError::io(format!("claude auth login failed: {e}"))),
            Err(_) => {
                let _ = child.kill().await;
                return Err(CommandError::timeout(format!("claude auth login did not finish within {} minutes", limit.as_secs() / 60)));
            }
        },
        Ok(()) = cancel => {
            let _ = child.kill().await;
            return Err(CommandError::io("Claude login cancelled"));
        }
    };
    // give the readers a moment for the last lines, then stop them
    for r in readers {
        let _ = tokio::time::timeout(Duration::from_millis(500), r).await;
    }
    outcome.map_err(|code| {
        let raw = tail.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
        let detail = login_error_detail(&String::from_utf8_lossy(&raw));
        let code = code.map_or_else(|| "killed by a signal".to_string(), |c| format!("exit code {c}"));
        CommandError::io(match detail {
            Some(d) => format!("claude auth login failed ({code}): {d}"),
            None => format!("claude auth login failed ({code})"),
        })
    })
}

/// The last non-empty output line for an error message: at most 200 characters, control
/// characters removed, and nothing with a URL in it (an OAuth URL carries its state).
fn login_error_detail(output: &str) -> Option<String> {
    let line = output.lines().map(str::trim).rfind(|l| !l.is_empty())?;
    if line.contains("://") {
        return None;
    }
    let clean: String = line.chars().filter(|c| !c.is_control()).take(200).collect();
    (!clean.is_empty()).then_some(clean)
}

/// Ask a running Hive5 Core to report this device's provider logins to the server now
/// (`providers.report`). Best effort: no daemon connection, or a daemon older than the method,
/// means the next regular report (at most 15 minutes) carries the new login.
pub async fn report_providers(mgr: &CoreManager) {
    if let Some(conn) = mgr.current().await {
        if let Err(e) = conn.call(Method::ProvidersReport, Value::Null).await {
            log::debug!("providers.report: {}", e.message());
        }
    }
}

// ---------------------------------------------------------------------------------------------
// typed daemon calls (one per method the web UI uses)
// ---------------------------------------------------------------------------------------------

/// A session / attachment id from the webview: non-empty, short, no control characters.
fn checked_id<'a>(what: &str, id: &'a str) -> CommandResult<&'a str> {
    if id.is_empty() || id.len() > MAX_ID_LEN || id.chars().any(char::is_control) {
        return Err(CommandError::invalid(format!("Invalid id ({what})")));
    }
    Ok(id)
}

#[derive(Deserialize)]
struct RunnerReply {
    runner: CoreRunnerInfo,
}

#[derive(Deserialize)]
struct SessionsReply {
    sessions: Vec<LocalCoreSession>,
}

#[derive(Deserialize)]
struct SessionReply {
    session: LocalCoreSession,
}

#[derive(Deserialize)]
struct TextReply {
    text: String,
}

#[derive(Deserialize)]
struct HerdrReply {
    herdr: LocalHerdrStatus,
}

pub async fn runner_status(app: &AppHandle, mgr: &CoreManager) -> CommandResult<CoreRunnerInfo> {
    let reply: RunnerReply = decode(Method::RunnerStatus, mgr.call(app, Method::RunnerStatus, Value::Null).await?)?;
    Ok(reply.runner)
}

pub async fn herdr_status(app: &AppHandle, mgr: &CoreManager) -> CommandResult<LocalHerdrStatus> {
    let reply: HerdrReply = decode(Method::HerdrStatus, mgr.call(app, Method::HerdrStatus, Value::Null).await?)?;
    Ok(reply.herdr)
}

pub async fn herdr_configure(app: &AppHandle, mgr: &CoreManager, settings: DeviceHerdrSettings) -> CommandResult<LocalHerdrStatus> {
    let params = json!({"export": settings.export, "import": settings.import});
    let reply: HerdrReply = decode(Method::HerdrConfigure, mgr.call(app, Method::HerdrConfigure, params).await?)?;
    Ok(reply.herdr)
}

/// Live sessions (exited ones only when asked).
pub async fn list_sessions(app: &AppHandle, mgr: &CoreManager, include_exited: bool) -> CommandResult<Vec<LocalCoreSession>> {
    let reply: SessionsReply = decode(Method::SessionList, mgr.call(app, Method::SessionList, json!({"includeExited": include_exited})).await?)?;
    Ok(reply.sessions)
}

/// Transcript (markdown) of an agent session, or the screen text of a terminal.
pub async fn read_transcript(app: &AppHandle, mgr: &CoreManager, session_id: &str) -> CommandResult<String> {
    let params = json!({"sessionId": checked_id("session", session_id)?, "format": "transcript"});
    let reply: TextReply = decode(Method::SessionRead, mgr.call(app, Method::SessionRead, params).await?)?;
    Ok(reply.text)
}

pub async fn attach(app: &AppHandle, mgr: &CoreManager, session_id: &str, mode: AttachMode, force: bool) -> CommandResult<CoreAttachment> {
    let params = json!({"sessionId": checked_id("session", session_id)?, "mode": mode, "force": force});
    decode(Method::SessionAttach, mgr.call(app, Method::SessionAttach, params).await?)
}

pub async fn detach(app: &AppHandle, mgr: &CoreManager, attachment_id: &str) -> CommandResult<()> {
    mgr.call(app, Method::SessionDetach, json!({"attachmentId": checked_id("attachment", attachment_id)?})).await?;
    Ok(())
}

/// A person's answer to a tool approval of a local session (`decidedBy: desktop`).
pub async fn approve(app: &AppHandle, mgr: &CoreManager, session_id: &str, request_id: &str, decision: ApprovalDecision) -> CommandResult<LocalCoreSession> {
    let params = json!({
        "sessionId": checked_id("session", session_id)?,
        "requestId": checked_id("approval request", request_id)?,
        "decision": decision,
        "decidedBy": "desktop",
    });
    let reply: SessionReply = decode(Method::SessionApprove, mgr.call(app, Method::SessionApprove, params).await?)?;
    Ok(reply.session)
}

/// Keystrokes for a terminal this app controls (the daemon checks the controller).
pub async fn terminal_input(app: &AppHandle, mgr: &CoreManager, session_id: &str, data: &str) -> CommandResult<()> {
    if data.len() > MAX_TERMINAL_INPUT {
        return Err(CommandError::invalid("Too many characters at once"));
    }
    mgr.call(app, Method::TerminalInput, json!({"sessionId": checked_id("session", session_id)?, "data": data})).await?;
    Ok(())
}

pub async fn terminal_resize(app: &AppHandle, mgr: &CoreManager, session_id: &str, cols: u16, rows: u16) -> CommandResult<()> {
    let params = json!({"sessionId": checked_id("session", session_id)?, "cols": cols.clamp(20, 400), "rows": rows.clamp(5, 200)});
    mgr.call(app, Method::TerminalResize, params).await?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// runner (device token in the keychain)
// ---------------------------------------------------------------------------------------------

pub fn validate_repo_path(path: &str) -> CommandResult<()> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(CommandError::invalid(format!("The path {path} is not absolute")));
    }
    if !p.is_dir() {
        return Err(CommandError::invalid(format!("The directory {path} does not exist")));
    }
    if !p.join(".git").exists() {
        return Err(CommandError::invalid(format!("{path} is not a git repository (no .git)")));
    }
    Ok(())
}

pub async fn configure_runner(app: &AppHandle, mgr: &CoreManager, input: RunnerConfigureInput) -> CommandResult<CoreRunnerInfo> {
    if !(input.server.starts_with("https://") || input.server.starts_with("http://")) {
        return Err(CommandError::invalid("Invalid server address"));
    }
    for path in input.projects.iter().chain(input.repos.iter()).flat_map(|m| m.values().flatten()) {
        validate_repo_path(path)?;
    }
    let token = match input.device_token.filter(|t| !t.is_empty()) {
        Some(t) => {
            if !t.starts_with("hive_dev_") {
                return Err(CommandError::invalid("Invalid device token"));
            }
            store_token(&t)?;
            t
        }
        None => load_token()?.ok_or_else(|| CommandError::invalid("This device is not paired: pair it in Settings → Devices"))?,
    };
    let enable = input.enable.unwrap_or(true);
    let mut params = json!({"server": input.server, "deviceToken": token, "enable": enable});
    if let Some(p) = input.projects {
        params["projects"] = json!(p);
    }
    if let Some(r) = input.repos {
        params["repos"] = json!(r);
    }
    if let Some(n) = input.max_concurrent_runs {
        params["maxConcurrentRuns"] = json!(n);
    }
    let reply: RunnerReply = decode(Method::RunnerConfigure, mgr.call(app, Method::RunnerConfigure, params).await?)?;
    let mut s = load_settings(app);
    s.share_device = enable;
    s.server = Some(input.server);
    save_settings(app, &s)?;
    Ok(reply.runner)
}

/// Start a terminal session with the user's default shell in a local directory. The webview never
/// chooses the command (only `session.start` with `kind: terminal`, no `terminal.command`); the
/// daemon confines `cwd` to its workspace roots (mapped project repositories).
pub async fn start_terminal(app: &AppHandle, mgr: &CoreManager, input: TerminalStartInput) -> CommandResult<LocalCoreSession> {
    validate_repo_path(&input.cwd)?;
    let name = input.name.unwrap_or_else(|| "Terminal".into()).chars().take(80).collect::<String>();
    let params = json!({
        "kind": "terminal",
        "name": name,
        "cwd": input.cwd,
        "labels": {"hive.source": "desktop"},
        "terminal": {"cols": input.cols.clamp(20, 400), "rows": input.rows.clamp(5, 200)},
    });
    let reply: SessionReply = decode(Method::SessionStart, mgr.call(app, Method::SessionStart, params).await?)?;
    Ok(reply.session)
}

pub async fn disable_runner(app: &AppHandle, mgr: &CoreManager, forget: bool) -> CommandResult<CoreRunnerInfo> {
    let res = mgr.call(app, Method::RunnerDisable, json!({"forget": forget})).await;
    let mut s = load_settings(app);
    s.share_device = false;
    if forget {
        s.server = None;
        delete_token()?;
    }
    save_settings(app, &s)?;
    let reply: RunnerReply = decode(Method::RunnerDisable, res?)?;
    Ok(reply.runner)
}

fn store_token(token: &str) -> CommandResult<()> {
    crate::secure::set(TOKEN_KEY, token).map_err(|e| CommandError::io(format!("Could not save the device token in the keychain: {}", e.message())))
}

fn load_token() -> CommandResult<Option<String>> {
    crate::secure::get(TOKEN_KEY).map_err(|e| CommandError::io(format!("Could not read the device token from the keychain: {}", e.message())))
}

fn delete_token() -> CommandResult<()> {
    crate::secure::delete(TOKEN_KEY)
}

pub fn has_token() -> bool {
    matches!(load_token(), Ok(Some(_)))
}

/// App start: connect (or start the daemon) and re-enable the runner when the device is shared.
pub async fn on_app_start(app: AppHandle) {
    let mgr = app.state::<CoreManager>();
    if sidecar_path().is_none() {
        // dev builds without the sidecar: try an already running daemon only
        if connect(&app, &default_socket_path()).await.is_err() {
            return;
        }
    }
    if let Err(e) = mgr.ensure(&app).await {
        log::warn!("hive5-core unavailable: {e}");
        return;
    }
    let s = load_settings(&app);
    if let (true, Some(server)) = (s.share_device, s.server.clone()) {
        if has_token() {
            let input = RunnerConfigureInput { server, device_token: None, projects: None, repos: None, enable: Some(true), max_concurrent_runs: None };
            if let Err(e) = configure_runner(&app, &mgr, input).await {
                log::warn!("starting the device runner failed: {e}");
            }
        }
    }
    // reconnect when the daemon restarts (upgrade, crash)
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let mgr = app.state::<CoreManager>();
            if mgr.current().await.is_none() {
                let _ = mgr.ensure(&app).await;
            }
        }
    });
}

/// App quit: stop the daemon unless it should keep running in the background.
pub async fn on_app_exit(app: &AppHandle) {
    let s = load_settings(app);
    let mgr = app.state::<CoreManager>();
    if !s.keep_running {
        if let Err(e) = mgr.stop(true).await {
            log::warn!("stopping hive5-core failed: {e}");
        }
    }
    mgr.disconnect().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_versions() {
        assert_eq!(parse_version("hive5-core 0.2.0 (protocol 1)"), Some((0, 2, 0)));
        assert_eq!(parse_version("1.10.3-beta.1"), Some((1, 10, 3)));
        assert_eq!(parse_version("hive5-core 2"), Some((2, 0, 0)));
        assert_eq!(parse_version("nothing"), None);
        assert!(parse_version("0.10.0").unwrap() > parse_version("0.9.9").unwrap());
    }

    #[test]
    fn parses_claude_status() {
        let s =
            parse_claude_status(r#"{"loggedIn":true,"authMethod":"claude.ai","email":"ala@example.com","subscriptionType":"max","orgName":"Acme"}"#).unwrap();
        assert!(s.logged_in);
        assert_eq!(s.email.as_deref(), Some("ala@example.com"));
        assert_eq!(s.plan.as_deref(), Some("max"));
        assert_eq!(s.organization.as_deref(), Some("Acme"));
        let out = parse_claude_status(r#"{"loggedIn":false,"authMethod":"none"}"#).unwrap();
        assert!(!out.logged_in);
        assert!(parse_claude_status("Not logged in").is_err());
    }

    /// A fake `claude` CLI (PLQ-587): a shell script that records its argv and runs `body`.
    #[cfg(unix)]
    fn fake_claude(dir: &Path, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let bin = dir.join("claude");
        std::fs::write(&bin, format!("#!/bin/sh\necho \"$@\" > \"{}\"\n{body}\n", dir.join("argv").display())).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        bin
    }

    #[cfg(unix)]
    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hive-claude-login-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn claude_login_runs_the_fixed_argv() {
        let dir = temp_dir("ok");
        let bin = fake_claude(&dir, "echo 'Login successful.'\nexit 0");
        let (_tx, rx) = oneshot::channel();
        run_claude_login(&bin, Duration::from_secs(10), rx).await.unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("argv")).unwrap().trim(), "auth login");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn claude_login_failure_reports_the_last_line_without_urls() {
        let dir = temp_dir("fail");
        let bin = fake_claude(&dir, "echo 'Open https://claude.ai/oauth/authorize?state=abc'\necho 'OAuth error: access denied' >&2\nexit 3");
        let (_tx, rx) = oneshot::channel();
        let err = run_claude_login(&bin, Duration::from_secs(10), rx).await.unwrap_err();
        assert!(matches!(err, CommandError::Io { .. }), "{err:?}");
        assert_eq!(err.message(), "claude auth login failed (exit code 3): OAuth error: access denied");

        let bin = fake_claude(&dir, "echo 'Visit https://claude.ai/oauth/authorize?state=abc'\nexit 1");
        let (_tx, rx) = oneshot::channel();
        let err = run_claude_login(&bin, Duration::from_secs(10), rx).await.unwrap_err();
        assert_eq!(err.message(), "claude auth login failed (exit code 1)");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn claude_login_times_out_and_can_be_cancelled() {
        let dir = temp_dir("slow");
        let bin = fake_claude(&dir, "exec sleep 30");
        let (_tx, rx) = oneshot::channel();
        let started = std::time::Instant::now();
        let err = run_claude_login(&bin, Duration::from_millis(300), rx).await.unwrap_err();
        assert!(matches!(err, CommandError::Timeout { .. }), "{err:?}");
        assert!(started.elapsed() < Duration::from_secs(5));

        let (tx, rx) = oneshot::channel();
        let started = std::time::Instant::now();
        let login = tokio::spawn(async move { run_claude_login(&bin, Duration::from_secs(30), rx).await });
        tokio::time::sleep(Duration::from_millis(200)).await;
        tx.send(()).unwrap();
        let err = login.await.unwrap().unwrap_err();
        assert_eq!(err.message(), "Claude login cancelled");
        assert!(started.elapsed() < Duration::from_secs(5));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A browser the CLI starts may keep its output pipes open: the exit of the CLI ends the wait.
    #[cfg(unix)]
    #[tokio::test]
    async fn claude_login_does_not_wait_for_inherited_pipes() {
        let dir = temp_dir("pipes");
        let bin = fake_claude(&dir, "sleep 20 &\nexit 0");
        let (_tx, rx) = oneshot::channel();
        let started = std::time::Instant::now();
        run_claude_login(&bin, Duration::from_secs(10), rx).await.unwrap();
        assert!(started.elapsed() < Duration::from_secs(5));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn claude_login_reports_a_missing_cli() {
        let err = run_claude_login(Path::new("/nonexistent/hive-test/claude"), Duration::from_secs(5), oneshot::channel().1).await.unwrap_err();
        assert!(err.message().starts_with("Could not start claude auth login"), "{err:?}");
    }

    /// The complete list of daemon methods this app can send. Adding one is a security decision
    /// (HIVE5-CORE.md §12): it must come with its own typed command in `commands.rs`.
    #[test]
    fn allow_lists_methods() {
        let names: Vec<&str> = Method::ALL.iter().map(|m| m.as_str()).collect();
        assert_eq!(
            names,
            [
                "server.hello",
                "server.stop",
                "events.subscribe",
                "session.list",
                "session.start",
                "session.read",
                "session.attach",
                "session.detach",
                "session.approve",
                "terminal.input",
                "terminal.resize",
                "runner.status",
                "runner.configure",
                "runner.disable",
                "herdr.status",
                "herdr.configure",
                "providers.report",
            ]
        );
        // herdr screens reach the web UI only through the owner's server; arbitrary input and
        // sessions with a webview-chosen command are not reachable
        for forbidden in ["herdr.read", "session.send", "session.kill", "session.update", "rpc.discover"] {
            assert!(!names.contains(&forbidden), "{forbidden}");
        }
    }

    #[test]
    fn checks_ids_from_the_webview() {
        assert!(checked_id("session", "s_01HXYZ").is_ok());
        assert!(checked_id("session", "").is_err());
        assert!(checked_id("session", &"x".repeat(MAX_ID_LEN + 1)).is_err());
        assert!(checked_id("session", "a\nb").is_err());
    }

    #[test]
    fn decodes_replies_or_reports_a_protocol_error() {
        let ok: TextReply = decode(Method::SessionRead, json!({"format": "transcript", "text": "hej"})).unwrap();
        assert_eq!(ok.text, "hej");
        let err = decode::<TextReply>(Method::SessionRead, json!({"format": "screen"})).err().unwrap();
        assert!(matches!(err, CommandError::Protocol { .. }), "{err:?}");
        assert!(err.message().contains("session.read"));
    }

    #[test]
    fn validates_repo_paths() {
        assert!(validate_repo_path("relative/path").is_err());
        assert!(validate_repo_path("/definitely/not/here").is_err());
        let dir = std::env::temp_dir().join(format!("hive-desktop-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        assert!(validate_repo_path(dir.to_str().unwrap()).is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn socket_path_honours_overrides() {
        std::env::set_var("HIVE5_CORE_SOCKET", "/tmp/x.sock");
        assert_eq!(default_socket_path(), PathBuf::from("/tmp/x.sock"));
        std::env::remove_var("HIVE5_CORE_SOCKET");
        std::env::set_var("HIVE5_CORE_STATE_DIR", "/tmp/hcstate");
        assert_eq!(default_socket_path(), PathBuf::from("/tmp/hcstate/run/hive5-core.sock"));
        std::env::remove_var("HIVE5_CORE_STATE_DIR");
    }
}
