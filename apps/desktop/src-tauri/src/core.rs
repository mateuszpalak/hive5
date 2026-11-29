//! Hive5 Core sidecar (docs/HIVE-CORE.md §12): the bundled `hive-core` daemon runs the user's
//! agent sessions locally (own Claude login and limits, local repositories) and — when the user
//! shares this device — executes Hive5 runs as a device runner.
//!
//! - On start the app reuses a running daemon (socket answers `server.hello` with a version ≥
//!   the bundled one) or spawns `hive-core daemon --runner` (it daemonizes and keeps running after
//!   the app quits unless "Działaj w tle po zamknięciu aplikacji" is off → `server.stop {drain}`).
//! - One JSON-RPC connection (NDJSON over the unix socket / named pipe) with a subscription to
//!   all events; events reach the web UI as `core://event`, terminal bytes as
//!   `core://terminal-output`, connection changes as `core://state`.
//! - The device token lives in the OS keychain (`runner.deviceToken`) and is handed to the daemon
//!   with `runner.configure`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, Mutex};

const PROTOCOL: u64 = 1;
const CLIENT_NAME: &str = "hive-desktop";
const TOKEN_KEY: &str = "runner.deviceToken";
const SETTINGS_FILE: &str = "core-settings.json";
const MAX_LINE: usize = 8 * 1024 * 1024;

/// Methods the web UI may call through `core_call` (HIVE-CORE.md §12).
pub const ALLOWED_METHODS: &[&str] = &[
    "server.status",
    "session.list",
    "session.get",
    "session.read",
    "session.attach",
    "session.detach",
    "session.approve",
    "session.ack",
    "session.send",
    "session.interrupt",
    "session.kill",
    "terminal.input",
    "terminal.resize",
    "runner.status",
    "runner.disable",
    // herdr integration (§17): diagnostics in Ustawienia → Urządzenia, and the local opt-in
    // when the server is too old to store the device setting
    "herdr.status",
    "herdr.configure",
];

pub fn method_allowed(method: &str) -> bool {
    ALLOWED_METHODS.contains(&method)
}

// ---------------------------------------------------------------------------------------------
// paths (same rules as `defaultSocketPath` in packages/hive-core-client)
// ---------------------------------------------------------------------------------------------

fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

fn home_dir() -> PathBuf {
    env_nonempty("HOME").or_else(|| env_nonempty("USERPROFILE")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

pub fn default_state_dir() -> PathBuf {
    if let Some(d) = env_nonempty("HIVE_CORE_STATE_DIR") {
        return PathBuf::from(d);
    }
    if cfg!(windows) {
        let base = env_nonempty("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| home_dir().join("AppData").join("Local"));
        return base.join("hive-core");
    }
    if cfg!(target_os = "macos") {
        return home_dir().join("Library").join("Application Support").join("hive-core");
    }
    env_nonempty("XDG_STATE_HOME").map(PathBuf::from).unwrap_or_else(|| home_dir().join(".local").join("state")).join("hive-core")
}

pub fn default_socket_path() -> PathBuf {
    if let Some(s) = env_nonempty("HIVE_CORE_SOCKET") {
        return PathBuf::from(s);
    }
    if cfg!(windows) {
        let user = env_nonempty("USERNAME").unwrap_or_else(|| "user".into());
        return PathBuf::from(format!(r"\\.\pipe\hive-core-{user}"));
    }
    if cfg!(target_os = "linux") && env_nonempty("HIVE_CORE_STATE_DIR").is_none() {
        if let Some(rt) = env_nonempty("XDG_RUNTIME_DIR") {
            return PathBuf::from(rt).join("hive-core").join("hive-core.sock");
        }
    }
    default_state_dir().join("run").join("hive-core.sock")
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

/// The bundled sidecar (next to the app executable), then $HIVE_CORE_BIN, then PATH.
pub fn sidecar_path() -> Option<PathBuf> {
    if let Some(p) = env_nonempty("HIVE_CORE_BIN").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(p);
    }
    let exe_name = if cfg!(windows) { "hive-core.exe" } else { "hive-core" };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join(exe_name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    find_on_path("hive-core")
}

pub fn claude_path() -> Option<PathBuf> {
    env_nonempty("HIVE_CLAUDE_BIN").map(PathBuf::from).filter(|p| p.is_file()).or_else(|| find_on_path("claude"))
}

/// "hive-core 0.2.0 (protocol 1)" → (0, 2, 0)
pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let token = text.split_whitespace().find(|t| t.chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    let core = token.split(['-', '+']).next()?;
    let mut it = core.split('.').map(|p| p.parse::<u64>().ok());
    Some((it.next()??, it.next().flatten().unwrap_or(0), it.next().flatten().unwrap_or(0)))
}

// ---------------------------------------------------------------------------------------------
// settings (keep the daemon running after the app quits)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CoreSettings {
    /// "Działaj w tle po zamknięciu aplikacji" (default on)
    pub keep_running: bool,
    /// "Udostępniaj to urządzenie" — start the runner with the stored device token
    pub share_device: bool,
    /// Hive5 server the device token belongs to
    pub server: Option<String>,
}

impl Default for CoreSettings {
    fn default() -> Self {
        Self { keep_running: true, share_device: false, server: None }
    }
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(SETTINGS_FILE))
}

pub fn load_settings(app: &AppHandle) -> CoreSettings {
    settings_path(app).and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save_settings(app: &AppHandle, s: &CoreSettings) -> Result<(), String> {
    let path = settings_path(app).ok_or("brak katalogu konfiguracji aplikacji")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(tmp, path).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------------------------
// JSON-RPC connection
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    fn local(message: impl Into<String>) -> Self {
        Self { code: -32090, message: message.into(), data: None }
    }
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, RpcError>>>>>;

pub struct Conn {
    tx: mpsc::UnboundedSender<String>,
    pending: Pending,
    next_id: AtomicU64,
    hello: Value,
    alive: Arc<AtomicBool>,
}

impl Conn {
    async fn call(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, RpcError> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err(RpcError::local("Połączenie z Hive5 Core zostało zerwane"));
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (otx, orx) = oneshot::channel();
        self.pending.lock().await.insert(id, otx);
        let msg = if params.is_null() {
            json!({"jsonrpc": "2.0", "id": id, "method": method})
        } else {
            json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
        };
        if self.tx.send(format!("{msg}\n")).is_err() {
            self.pending.lock().await.remove(&id);
            return Err(RpcError::local("Połączenie z Hive5 Core zostało zerwane"));
        }
        match tokio::time::timeout(timeout, orx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err(RpcError::local("Połączenie z Hive5 Core zostało zerwane")),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(RpcError { code: -32008, message: format!("{method}: przekroczono czas oczekiwania"), data: None })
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
    // ERROR_PIPE_BUSY (231): every pipe instance is taken right now — retry briefly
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
                                Some(e) => Err(RpcError {
                                    code: e.get("code").and_then(Value::as_i64).unwrap_or(-32603),
                                    message: e.get("message").and_then(Value::as_str).unwrap_or("błąd Hive5 Core").to_string(),
                                    data: e.get("data").cloned(),
                                }),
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
                let _ = tx.send(Err(RpcError::local("Połączenie z Hive5 Core zostało zerwane")));
            }
            let _ = app.emit("core://state", json!({"connected": false}));
        }
    });

    let conn = Conn { tx, pending, next_id: AtomicU64::new(1), hello: Value::Null, alive };
    let hello = conn
        .call("server.hello", json!({"client": {"name": CLIENT_NAME, "version": env!("CARGO_PKG_VERSION")}, "protocol": PROTOCOL}), Duration::from_secs(5))
        .await
        .map_err(|e| e.message)?;
    if hello.get("protocol").and_then(Value::as_u64) != Some(PROTOCOL) {
        return Err("Niezgodna wersja protokołu Hive5 Core".into());
    }
    let conn = Conn { hello, ..conn };
    // live events for the UI (devices panel, local sessions, approvals)
    conn.call("events.subscribe", json!({}), Duration::from_secs(10)).await.map_err(|e| e.message)?;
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

// ---------------------------------------------------------------------------------------------
// manager
// ---------------------------------------------------------------------------------------------

#[derive(Default)]
pub struct CoreManager {
    conn: Mutex<Option<Arc<Conn>>>,
    last_error: Mutex<Option<String>>,
    starting: Mutex<()>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreInfo {
    /// a hive-core binary is available (bundled sidecar or on PATH)
    pub installed: bool,
    pub connected: bool,
    pub socket: String,
    pub state_dir: String,
    pub sidecar: Option<String>,
    pub version: Option<String>,
    pub daemon_id: Option<String>,
    pub error: Option<String>,
    pub settings: CoreSettings,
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
    pub async fn ensure(&self, app: &AppHandle) -> Result<Arc<Conn>, String> {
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
                        log::info!("hive-core {r:?} is older than the bundled {b:?} — upgrading");
                        let _ = conn.call("server.stop", json!({"drain": true, "timeoutSec": 60}), Duration::from_secs(90)).await;
                        tokio::time::sleep(Duration::from_millis(500)).await;
                    }
                    _ => return Ok(conn),
                }
            }
            let bin = bundled.clone().ok_or("Brak programu hive-core w aplikacji — zainstaluj aktualną wersję Hive5")?;
            spawn_daemon(&bin)?;
            let mut last = String::new();
            for _ in 0..50 {
                tokio::time::sleep(Duration::from_millis(200)).await;
                match connect(app, &socket).await {
                    Ok(c) => return Ok(c),
                    Err(e) => last = e,
                }
            }
            Err(format!("Hive5 Core nie uruchomił się ({last})"))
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
                Err(e)
            }
        }
    }

    pub async fn call(&self, app: &AppHandle, method: &str, params: Value) -> Result<Value, RpcError> {
        let conn = self.ensure(app).await.map_err(RpcError::local)?;
        let timeout = if method == "server.stop" { Duration::from_secs(120) } else { Duration::from_secs(30) };
        conn.call(method, params, timeout).await
    }

    /// Stop the daemon (drain = let running turns finish first).
    pub async fn stop(&self, drain: bool) -> Result<(), String> {
        let Some(conn) = self.current().await else { return Ok(()) };
        conn.call("server.stop", json!({"drain": drain, "timeoutSec": 60}), Duration::from_secs(90)).await.map_err(|e| e.message)?;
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

/// `hive-core daemon --runner` — it detaches itself and outlives the app.
fn spawn_daemon(bin: &Path) -> Result<(), String> {
    let mut cmd = std::process::Command::new(bin);
    cmd.args(["daemon", "--runner"])
        .env("PATH", augmented_path())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if let Some(claude) = claude_path() {
        cmd.env("HIVE_CORE_CLAUDE_PATH", claude);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Nie udało się uruchomić hive-core: {e}"))?;
    // unix: the parent exits right after daemonizing — reap it
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// local Claude Code login (`claude auth status --json`)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub logged_in: bool,
    pub email: Option<String>,
    pub plan: Option<String>,
    pub organization: Option<String>,
    pub auth_method: Option<String>,
    pub error: Option<String>,
}

pub fn parse_claude_status(raw: &str) -> Result<ClaudeStatus, String> {
    let v: Value = serde_json::from_str(raw.trim()).map_err(|e| format!("Nieoczekiwana odpowiedź claude auth status: {e}"))?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    Ok(ClaudeStatus {
        installed: true,
        logged_in: v.get("loggedIn").and_then(Value::as_bool).unwrap_or(false),
        email: s("email"),
        plan: s("subscriptionType").or_else(|| s("planTier")),
        organization: s("orgName"),
        auth_method: s("authMethod"),
        ..Default::default()
    })
}

pub async fn claude_status() -> ClaudeStatus {
    let Some(bin) = claude_path() else {
        return ClaudeStatus {
            error: Some("Nie znaleziono Claude Code CLI (claude) — zainstaluj go: npm install -g @anthropic-ai/claude-code".into()),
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
            Ok(s) => ClaudeStatus { path, version, ..s },
            Err(e) => ClaudeStatus { installed: true, path, version, error: Some(e), ..Default::default() },
        },
        Ok(Err(e)) => ClaudeStatus { installed: true, path, version, error: Some(e.to_string()), ..Default::default() },
        Err(_) => ClaudeStatus { installed: true, path, version, error: Some("claude auth status nie odpowiedział w 20 s".into()), ..Default::default() },
    }
}

// ---------------------------------------------------------------------------------------------
// runner (device token in the keychain)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerConfigureInput {
    pub server: String,
    /// new token (pairing just finished); omitted = the one in the keychain
    pub device_token: Option<String>,
    /// project id → local repo path (null removes)
    pub projects: Option<HashMap<String, Option<String>>>,
    pub enable: Option<bool>,
    pub max_concurrent_runs: Option<u32>,
}

pub fn validate_repo_path(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(format!("Ścieżka {path} nie jest bezwzględna"));
    }
    if !p.is_dir() {
        return Err(format!("Katalog {path} nie istnieje"));
    }
    if !p.join(".git").exists() {
        return Err(format!("{path} nie jest repozytorium git (brak .git)"));
    }
    Ok(())
}

pub async fn configure_runner(app: &AppHandle, mgr: &CoreManager, input: RunnerConfigureInput) -> Result<Value, RpcError> {
    if !(input.server.starts_with("https://") || input.server.starts_with("http://")) {
        return Err(RpcError::local("Niepoprawny adres serwera"));
    }
    if let Some(projects) = &input.projects {
        for path in projects.values().flatten() {
            validate_repo_path(path).map_err(RpcError::local)?;
        }
    }
    let token = match input.device_token.filter(|t| !t.is_empty()) {
        Some(t) => {
            if !t.starts_with("hive_dev_") {
                return Err(RpcError::local("Niepoprawny token urządzenia"));
            }
            store_token(&t)?;
            t
        }
        None => load_token()?.ok_or_else(|| RpcError::local("To urządzenie nie jest sparowane — sparuj je w Ustawienia → Urządzenia"))?,
    };
    let enable = input.enable.unwrap_or(true);
    let mut params = json!({"server": input.server, "deviceToken": token, "enable": enable});
    if let Some(p) = input.projects {
        params["projects"] = json!(p);
    }
    if let Some(n) = input.max_concurrent_runs {
        params["maxConcurrentRuns"] = json!(n);
    }
    let res = mgr.call(app, "runner.configure", params).await?;
    let mut s = load_settings(app);
    s.share_device = enable;
    s.server = Some(input.server);
    save_settings(app, &s).map_err(RpcError::local)?;
    Ok(res)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStartInput {
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    pub name: Option<String>,
}

/// Start a terminal session with the user's default shell in a local directory. The webview never
/// chooses the command (only `session.start` with `kind: terminal`, no `terminal.command`); the
/// daemon confines `cwd` to its workspace roots (mapped project repositories).
pub async fn start_terminal(app: &AppHandle, mgr: &CoreManager, input: TerminalStartInput) -> Result<Value, RpcError> {
    validate_repo_path(&input.cwd).map_err(RpcError::local)?;
    let name = input.name.unwrap_or_else(|| "Terminal".into()).chars().take(80).collect::<String>();
    let params = json!({
        "kind": "terminal",
        "name": name,
        "cwd": input.cwd,
        "labels": {"hive.source": "desktop"},
        "terminal": {"cols": input.cols.clamp(20, 400), "rows": input.rows.clamp(5, 200)},
    });
    mgr.call(app, "session.start", params).await
}

pub async fn disable_runner(app: &AppHandle, mgr: &CoreManager, forget: bool) -> Result<Value, RpcError> {
    let res = mgr.call(app, "runner.disable", json!({"forget": forget})).await;
    let mut s = load_settings(app);
    s.share_device = false;
    if forget {
        s.server = None;
        delete_token()?;
    }
    save_settings(app, &s).map_err(RpcError::local)?;
    res
}

#[cfg(desktop)]
fn store_token(token: &str) -> Result<(), RpcError> {
    crate::secure::set(TOKEN_KEY, token).map_err(|e| RpcError::local(format!("Nie udało się zapisać tokenu urządzenia w pęku kluczy: {e}")))
}
#[cfg(desktop)]
fn load_token() -> Result<Option<String>, RpcError> {
    crate::secure::get(TOKEN_KEY).map_err(|e| RpcError::local(format!("Nie udało się odczytać tokenu urządzenia z pęku kluczy: {e}")))
}
#[cfg(desktop)]
fn delete_token() -> Result<(), RpcError> {
    crate::secure::delete(TOKEN_KEY).map_err(RpcError::local)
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
        log::warn!("hive-core unavailable: {e}");
        return;
    }
    let s = load_settings(&app);
    if let (true, Some(server)) = (s.share_device, s.server.clone()) {
        if has_token() {
            let input = RunnerConfigureInput { server, device_token: None, projects: None, enable: Some(true), max_concurrent_runs: None };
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
            log::warn!("stopping hive-core failed: {e}");
        }
    }
    mgr.disconnect().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_versions() {
        assert_eq!(parse_version("hive-core 0.2.0 (protocol 1)"), Some((0, 2, 0)));
        assert_eq!(parse_version("1.10.3-beta.1"), Some((1, 10, 3)));
        assert_eq!(parse_version("hive-core 2"), Some((2, 0, 0)));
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

    #[test]
    fn allow_lists_methods() {
        assert!(method_allowed("session.list"));
        assert!(method_allowed("session.approve"));
        assert!(!method_allowed("runner.configure")); // only through core_runner_configure (keychain)
        assert!(!method_allowed("session.start"));
        assert!(!method_allowed("server.stop"));
        assert!(method_allowed("herdr.status"));
        assert!(!method_allowed("herdr.read")); // herdr screens reach the web UI only through the owner's server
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
        std::env::set_var("HIVE_CORE_SOCKET", "/tmp/x.sock");
        assert_eq!(default_socket_path(), PathBuf::from("/tmp/x.sock"));
        std::env::remove_var("HIVE_CORE_SOCKET");
        std::env::set_var("HIVE_CORE_STATE_DIR", "/tmp/hcstate");
        assert_eq!(default_socket_path(), PathBuf::from("/tmp/hcstate/run/hive-core.sock"));
        std::env::remove_var("HIVE_CORE_STATE_DIR");
    }
}
