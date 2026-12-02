//! A Hive5 server on this computer through Docker (PLQ-526), for the first-run wizard's
//! "Run on this computer" (PLQ-527).
//!
//! - The compose file is `deploy/compose.yml` of this repository, compiled into the app
//!   (`include_str!`, one source, no hand-edited copy) and written to
//!   `<app data>/local-server/compose.yml` on every start, so an app update brings its compose file.
//! - `.env` next to it is created on the first start only (mode 0600 on Unix): random
//!   `POSTGRES_PASSWORD`, `SESSION_SECRET` and `HIVE_SETUP_TOKEN`, `HIVE_BIND=127.0.0.1`, a free
//!   port (3000 or the next free one, kept in the file) and `HIVE_PUBLIC_URL`. It is never
//!   rewritten: the database password and the setup token must stay what the containers know.
//! - `docker` runs with a direct argv (no shell), stdin closed, a timeout per call and bounded
//!   captured output. Error text shown to the UI is the CLI's last lines with the `.env` secrets
//!   masked; secrets and the setup token are never logged.
//! - The containers have `restart: unless-stopped`: after a reboot the engine starts them again,
//!   the app only reads their state. `local_server_stop` keeps the data (no `down -v` here).
//!
//! Docker Desktop, OrbStack, Colima and Rancher Desktop provide `docker`; Podman works through its
//! `docker` shim or its own `podman compose`. GUI apps on macOS do not inherit the shell's PATH, so
//! the CLI is also looked up in the usual install locations (see [`search_dirs`]).

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::error::{CommandError, CommandResult};
use crate::ipc::LocalServerStatus;

/// `deploy/compose.yml` (PLQ-524), the same file `docs/SELF-HOSTING.md` documents.
pub const COMPOSE_YML: &str = include_str!("../../../../deploy/compose.yml");

/// compose project name of the app's local server (containers `hive5-local-hive-server-1`, ...)
pub const PROJECT: &str = "hive5-local";
/// sub-directory of the app data dir with `compose.yml` and `.env`
pub const DIR_NAME: &str = "local-server";
const SERVER_SERVICE: &str = "hive-server";
const DEFAULT_PORT: u16 = 3000;
/// ports tried after the default one
const PORT_SPAN: u16 = 100;
/// prefix of the setup token (`SETUP_TOKEN_PREFIX` in packages/contracts/src/api.ts); the server
/// accepts it followed by at least 22 characters
pub const SETUP_TOKEN_PREFIX: &str = "hive_setup_";

/// stdout / stderr kept per `docker` call; the rest is read and dropped
const MAX_OUTPUT: u64 = 256 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const PS_TIMEOUT: Duration = Duration::from_secs(30);
const PULL_TIMEOUT: Duration = Duration::from_secs(20 * 60);
const UP_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// `stop_grace_period: 60s` in compose.yml, plus Postgres
const STOP_TIMEOUT: Duration = Duration::from_secs(150);
/// first start: migrations, plugin and catalog sync (compose healthcheck `start_period: 60s`)
const HEALTH_WAIT: Duration = Duration::from_secs(4 * 60);
const HEALTH_POLL: Duration = Duration::from_secs(2);
const HTTP_TIMEOUT: Duration = Duration::from_secs(3);

// ---------------------------------------------------------------------------------------------
// app state
// ---------------------------------------------------------------------------------------------

/// One start / stop at a time; `starting` makes `status` answer `starting` while a start pulls
/// images and waits for the healthcheck.
#[derive(Default)]
pub struct LocalServerManager {
    op: tokio::sync::Mutex<()>,
    starting: AtomicBool,
}

struct StartingFlag<'a>(&'a AtomicBool);

impl Drop for StartingFlag<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// `<app data>/local-server`
pub fn app_dir(app: &tauri::AppHandle) -> CommandResult<PathBuf> {
    use tauri::Manager;
    Ok(app.path().app_data_dir().map_err(|e| CommandError::io(e.to_string()))?.join(DIR_NAME))
}

// ---------------------------------------------------------------------------------------------
// finding the docker CLI
// ---------------------------------------------------------------------------------------------

fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

fn home_dir() -> Option<PathBuf> {
    env_nonempty("HOME").or_else(|| env_nonempty("USERPROFILE")).map(PathBuf::from)
}

/// The app's PATH, then where Docker Desktop, OrbStack, Colima (Homebrew), Rancher Desktop and
/// Podman install their CLI. Also the child's PATH, so `docker` finds its credential helpers and
/// the compose plugin's helpers.
pub(crate) fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> =
        std::env::var_os("PATH").map(|p| std::env::split_paths(&p).filter(|d| !d.as_os_str().is_empty()).collect()).unwrap_or_default();
    let mut extra: Vec<PathBuf> = Vec::new();
    if let Some(h) = home_dir() {
        extra.extend([h.join(".docker").join("bin"), h.join(".orbstack").join("bin"), h.join(".rd").join("bin"), h.join(".local").join("bin")]);
    }
    if cfg!(target_os = "macos") {
        extra.extend(
            ["/opt/homebrew/bin", "/Applications/Docker.app/Contents/Resources/bin", "/Applications/OrbStack.app/Contents/MacOS/xbin", "/opt/podman/bin"]
                .map(PathBuf::from),
        );
    }
    if cfg!(unix) {
        extra.extend(["/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    }
    if cfg!(windows) {
        let pf = env_nonempty("ProgramFiles").unwrap_or_else(|| r"C:\Program Files".into());
        extra.push(Path::new(&pf).join("Docker").join("Docker").join("resources").join("bin"));
        extra.push(Path::new(&pf).join("RedHat").join("Podman"));
    }
    for d in extra {
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    dirs
}

/// The container CLI: `$HIVE_DOCKER_BIN`, else `docker`, else `podman`, in [`search_dirs`].
pub fn find_docker() -> Option<PathBuf> {
    if let Some(p) = env_nonempty("HIVE_DOCKER_BIN").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(p);
    }
    let dirs = search_dirs();
    let exts: &[&str] = if cfg!(windows) { &[".exe", ""] } else { &[""] };
    ["docker", "podman"].iter().find_map(|name| dirs.iter().flat_map(|d| exts.iter().map(move |e| d.join(format!("{name}{e}")))).find(|p| p.is_file()))
}

// ---------------------------------------------------------------------------------------------
// running docker
// ---------------------------------------------------------------------------------------------

#[derive(Debug)]
struct Output {
    success: bool,
    stdout: String,
    stderr: String,
}

/// Variables compose.yml interpolates (`${NAME...}`) plus compose's own `COMPOSE_*`. They are
/// removed from the child's environment: compose prefers the process environment over `.env`, so
/// a stray `POSTGRES_PASSWORD` in the app's environment would give Postgres a different password
/// than the server reads from the mounted `.env`.
fn interpolated_vars(compose: &str) -> Vec<String> {
    let mut vars: Vec<String> = Vec::new();
    let mut rest = compose;
    while let Some(i) = rest.find("${") {
        rest = &rest[i + 2..];
        let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
        // `$${VAR}` is an escaped dollar for the container's shell, but removing it is harmless
        if !name.is_empty() && !vars.contains(&name) {
            vars.push(name);
        }
    }
    vars
}

async fn read_bounded<R: AsyncRead + Unpin>(reader: Option<R>) -> Vec<u8> {
    let Some(mut reader) = reader else { return Vec::new() };
    let mut buf = Vec::new();
    let _ = (&mut reader).take(MAX_OUTPUT).read_to_end(&mut buf).await;
    // keep draining so the child never blocks on a full pipe
    let _ = tokio::io::copy(&mut reader, &mut tokio::io::sink()).await;
    buf
}

/// Run the CLI with a direct argv (no shell), stdin closed, `timeout`, bounded output.
async fn run(bin: &Path, args: &[OsString], timeout: Duration) -> CommandResult<Output> {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if let Ok(path) = std::env::join_paths(search_dirs()) {
        cmd.env("PATH", path);
    }
    for var in interpolated_vars(COMPOSE_YML) {
        cmd.env_remove(var);
    }
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("COMPOSE_") {
            cmd.env_remove(key);
        }
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| CommandError::io(format!("could not run {}: {e}", bin.display())))?;
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    let waited = tokio::time::timeout(timeout, async {
        let (out, err, status) = tokio::join!(read_bounded(stdout), read_bounded(stderr), child.wait());
        (out, err, status)
    })
    .await;
    match waited {
        Ok((out, err, status)) => Ok(Output {
            success: status.map_err(|e| CommandError::io(e.to_string()))?.success(),
            stdout: String::from_utf8_lossy(&out).into_owned(),
            stderr: String::from_utf8_lossy(&err).into_owned(),
        }),
        Err(_) => {
            let _ = child.kill().await;
            let what = args.iter().take(2).map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>().join(" ");
            Err(CommandError::timeout(format!("docker {what} did not finish within {} s", timeout.as_secs())))
        }
    }
}

/// The last non-empty lines of `text` (at most 600 characters), with every secret replaced.
fn tail_redacted(text: &str, secrets: &[&str]) -> Option<String> {
    let mut clean = text.to_string();
    for s in secrets.iter().filter(|s| s.len() >= 8) {
        clean = clean.replace(s, "***");
    }
    let lines: Vec<&str> = clean.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let tail = lines[lines.len().saturating_sub(3)..].join("\n");
    if tail.is_empty() {
        return None;
    }
    let skip = tail.chars().count().saturating_sub(600);
    Some(tail.chars().skip(skip).collect())
}

/// A compose project of this app: `docker compose -p <name> --project-directory <dir> -f <dir>/compose.yml`.
pub struct Project {
    pub docker: PathBuf,
    pub dir: PathBuf,
    pub name: String,
}

impl Project {
    pub fn new(docker: PathBuf, dir: PathBuf) -> Self {
        Self { docker, dir, name: PROJECT.into() }
    }

    fn compose_args(&self, rest: &[&str]) -> Vec<OsString> {
        let mut args: Vec<OsString> = vec!["compose".into(), "-p".into(), self.name.clone().into(), "--project-directory".into(), self.dir.clone().into()];
        args.push("-f".into());
        args.push(self.dir.join("compose.yml").into());
        args.extend(rest.iter().map(OsString::from));
        args
    }

    async fn compose(&self, rest: &[&str], timeout: Duration) -> CommandResult<Output> {
        run(&self.docker, &self.compose_args(rest), timeout).await
    }
}

/// `Err(status)` when docker cannot be used right now (no compose plugin, engine not running).
async fn check_engine(docker: &Path) -> Result<(), LocalServerStatus> {
    match run(docker, &["compose".into(), "version".into()], PROBE_TIMEOUT).await {
        Ok(o) if o.success => {}
        Ok(_) => return Err(LocalServerStatus::ComposeMissing),
        Err(e) => return Err(LocalServerStatus::Error { message: e.message().to_string() }),
    }
    // `docker info` fails when the engine is down or its socket is not ours to use
    match run(docker, &["info".into(), "--format".into(), "{{.ServerVersion}}".into()], PROBE_TIMEOUT).await {
        Ok(o) if o.success => Ok(()),
        Ok(o) => Err(LocalServerStatus::DockerNotRunning { detail: tail_redacted(&o.stderr, &[]) }),
        Err(e) => Err(LocalServerStatus::DockerNotRunning { detail: Some(e.message().to_string()) }),
    }
}

// ---------------------------------------------------------------------------------------------
// .env
// ---------------------------------------------------------------------------------------------

/// `KEY=VALUE` lines of `.env` (comments and blank lines skipped, optional quotes removed).
pub fn parse_env(text: &str) -> BTreeMap<String, String> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| {
            let v = v.trim();
            let v = v.strip_prefix('"').and_then(|v| v.strip_suffix('"')).or_else(|| v.strip_prefix('\'').and_then(|v| v.strip_suffix('\''))).unwrap_or(v);
            (k.trim().to_string(), v.to_string())
        })
        .collect()
}

/// What the app reads back from its `.env`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalEnv {
    pub port: u16,
    pub setup_token: Option<String>,
    /// values masked in error text shown to the UI
    secrets: Vec<String>,
}

impl LocalEnv {
    pub fn from_text(text: &str) -> Self {
        let vars = parse_env(text);
        let port = vars.get("HIVE_PORT").and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT);
        let setup_token = vars.get("HIVE_SETUP_TOKEN").filter(|t| valid_setup_token(t)).cloned();
        let secrets = ["POSTGRES_PASSWORD", "SESSION_SECRET", "HIVE_SETUP_TOKEN", "GOOGLE_CLIENT_SECRET"]
            .iter()
            .filter_map(|k| vars.get(*k))
            .filter(|v| !v.is_empty())
            .cloned()
            .collect();
        Self { port, setup_token, secrets }
    }

    pub fn url(&self) -> String {
        local_url(self.port)
    }

    fn secret_refs(&self) -> Vec<&str> {
        self.secrets.iter().map(String::as_str).collect()
    }
}

pub fn local_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

/// Same rule as the server's `HIVE_SETUP_TOKEN` validation (apps/server/src/core/config.ts).
pub fn valid_setup_token(token: &str) -> bool {
    token.starts_with(SETUP_TOKEN_PREFIX) && token.len() >= SETUP_TOKEN_PREFIX.len() + 22 && token.len() <= 200
}

/// `bytes` random bytes as lowercase hex (plain characters: no quoting in `.env` or YAML).
pub fn random_hex(bytes: usize) -> CommandResult<String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| CommandError::io(format!("no random numbers from the OS: {e}")))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

/// Contents of a new `.env` for a server on `127.0.0.1:<port>`.
pub fn new_env_text(port: u16) -> CommandResult<String> {
    let postgres_password = random_hex(24)?;
    let session_secret = random_hex(32)?;
    let setup_token = format!("{SETUP_TOKEN_PREFIX}{}", random_hex(24)?);
    let url = local_url(port);
    Ok(format!(
        "# Hive5 server on this computer, created by the Hive5 desktop app (PLQ-526).\n\
         # Keep this file private: it holds the database password and the session secret.\n\
         # Variables: deploy/.env.example and docs/SELF-HOSTING.md in the Hive5 repository.\n\
         POSTGRES_PASSWORD={postgres_password}\n\
         SESSION_SECRET={session_secret}\n\
         HIVE_SETUP_TOKEN={setup_token}\n\
         HIVE_BIND=127.0.0.1\n\
         HIVE_PORT={port}\n\
         HIVE_PUBLIC_URL={url}\n\
         HIVE_IMAGE_TAG=latest\n"
    ))
}

/// The first port from `start` (up to [`PORT_SPAN`] further) that `is_free` accepts.
pub fn pick_port(start: u16, is_free: impl Fn(u16) -> bool) -> Option<u16> {
    (0..=PORT_SPAN).filter_map(|i| start.checked_add(i)).find(|p| is_free(*p))
}

/// Nothing listens on 127.0.0.1:`port` (where compose publishes the server).
pub fn port_is_free(port: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

fn create_private_dir(dir: &Path) -> CommandResult<()> {
    std::fs::create_dir_all(dir).map_err(|e| CommandError::io(format!("could not create {}: {e}", dir.display())))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Read `.env`, or create it (mode 0600, never overwritten: `create_new`) with a port chosen by
/// `pick`. Returns the env and whether it was created now.
pub fn ensure_env(dir: &Path, pick: impl FnOnce() -> Option<u16>) -> CommandResult<(LocalEnv, bool)> {
    use std::io::Write;
    let path = dir.join(".env");
    match std::fs::read_to_string(&path) {
        Ok(text) => return Ok((LocalEnv::from_text(&text), false)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(CommandError::io(format!("could not read {}: {e}", path.display()))),
    }
    let port = pick().ok_or_else(|| CommandError::io(format!("no free port between {DEFAULT_PORT} and {}", DEFAULT_PORT + PORT_SPAN)))?;
    let text = new_env_text(port)?;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = match opts.open(&path) {
        Ok(f) => f,
        // a concurrent first start won the race: use its file
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Ok((LocalEnv::from_text(&std::fs::read_to_string(&path)?), false)),
        Err(e) => return Err(CommandError::io(format!("could not create {}: {e}", path.display()))),
    };
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    Ok((LocalEnv::from_text(&text), true))
}

fn read_env(dir: &Path) -> CommandResult<Option<LocalEnv>> {
    match std::fs::read_to_string(dir.join(".env")) {
        Ok(text) => Ok(Some(LocalEnv::from_text(&text))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(CommandError::io(format!("could not read the local server settings: {e}"))),
    }
}

// ---------------------------------------------------------------------------------------------
// `docker compose ps --format json`
// ---------------------------------------------------------------------------------------------

/// One container of `docker compose ps --all --format json` (fields this module reads).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct PsEntry {
    #[serde(rename = "Service", default)]
    pub service: String,
    /// created, running, restarting, exited, paused, dead, removing
    #[serde(rename = "State", default)]
    pub state: String,
    /// healthy, starting, unhealthy, or empty without a healthcheck
    #[serde(rename = "Health", default)]
    pub health: String,
    #[serde(rename = "ExitCode", default)]
    pub exit_code: i64,
}

/// Compose v2 prints one JSON object per line (since 2.21); older versions print one JSON array.
pub fn parse_ps(stdout: &str) -> Result<Vec<PsEntry>, String> {
    let text = stdout.trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    if text.starts_with('[') {
        return serde_json::from_str(text).map_err(|e| format!("unexpected docker compose ps output: {e}"));
    }
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| serde_json::from_str(l).map_err(|e| format!("unexpected docker compose ps output: {e}")))
        .collect()
}

/// The status from the containers of the project (`starting`: a start is in progress).
pub fn compute_status(entries: &[PsEntry], port: u16, starting: bool) -> LocalServerStatus {
    let url = local_url(port);
    let server = entries.iter().find(|e| e.service == SERVER_SERVICE);
    let any_up = entries.iter().any(|e| matches!(e.state.as_str(), "running" | "restarting" | "created" | "paused"));
    match server {
        Some(s) if s.state == "running" && s.health == "healthy" => LocalServerStatus::Running { url, port },
        _ if starting => LocalServerStatus::Starting { url, port },
        _ if !any_up => LocalServerStatus::Stopped { port },
        Some(s) if s.state == "running" && s.health == "unhealthy" => {
            LocalServerStatus::Unhealthy { url, port, detail: Some("The server's healthcheck fails".into()) }
        }
        Some(s) if s.state == "running" || s.state == "created" => LocalServerStatus::Starting { url, port },
        Some(s) if s.state == "restarting" => LocalServerStatus::Unhealthy { url, port, detail: Some("The server keeps restarting".into()) },
        Some(s) if s.state == "paused" => LocalServerStatus::Unhealthy { url, port, detail: Some("The server container is paused".into()) },
        Some(s) => LocalServerStatus::Unhealthy { url, port, detail: Some(format!("The server stopped (exit code {})", s.exit_code)) },
        None => LocalServerStatus::Unhealthy { url, port, detail: Some("The server container is missing".into()) },
    }
}

// ---------------------------------------------------------------------------------------------
// HTTP checks
// ---------------------------------------------------------------------------------------------

fn http_client() -> CommandResult<reqwest::Client> {
    // loopback only, but reqwest is built with rustls and needs a crypto provider to build a client
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .map_err(|e| CommandError::network(e.to_string()))
}

async fn get_json(client: &reqwest::Client, url: &str) -> Option<serde_json::Value> {
    let res = client.get(url).header(reqwest::header::ACCEPT, "application/json").send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let body = res.bytes().await.ok()?;
    if body.len() > 64 * 1024 {
        return None;
    }
    serde_json::from_slice(&body).ok()
}

async fn healthy(client: &reqwest::Client, port: u16) -> bool {
    get_json(client, &format!("{}/api/health", local_url(port))).await.is_some_and(|v| v.get("ok") == Some(&serde_json::Value::Bool(true)))
}

/// `GET /api/setup` → `needsSetup` (None when the server does not answer).
async fn needs_setup(client: &reqwest::Client, port: u16) -> Option<bool> {
    get_json(client, &format!("{}/api/setup", local_url(port))).await?.get("needsSetup")?.as_bool()
}

// ---------------------------------------------------------------------------------------------
// operations
// ---------------------------------------------------------------------------------------------

/// The engine is usable and the project's `.env` exists: the project and its env.
async fn open_project(dir: &Path) -> Result<(Project, LocalEnv), LocalServerStatus> {
    let Some(docker) = find_docker() else { return Err(LocalServerStatus::DockerMissing) };
    check_engine(&docker).await?;
    match read_env(dir) {
        Ok(Some(env)) => Ok((Project::new(docker, dir.to_path_buf()), env)),
        Ok(None) => Err(LocalServerStatus::NotSetUp),
        Err(e) => Err(LocalServerStatus::Error { message: e.message().to_string() }),
    }
}

async fn project_status(project: &Project, env: &LocalEnv, starting: bool) -> LocalServerStatus {
    if !project.dir.join("compose.yml").is_file() {
        return if starting { LocalServerStatus::Starting { url: env.url(), port: env.port } } else { LocalServerStatus::Stopped { port: env.port } };
    }
    match project.compose(&["ps", "--all", "--format", "json"], PS_TIMEOUT).await {
        Ok(o) if o.success => match parse_ps(&o.stdout) {
            Ok(entries) => match compute_status(&entries, env.port, starting) {
                // compose marks the container healthy only after its first healthcheck interval
                // (15 s); the server may answer before that
                LocalServerStatus::Starting { url, port } if !starting => match http_client() {
                    Ok(client) if healthy(&client, port).await => LocalServerStatus::Running { url, port },
                    _ => LocalServerStatus::Starting { url, port },
                },
                status => status,
            },
            Err(message) => LocalServerStatus::Error { message },
        },
        Ok(o) => LocalServerStatus::Error { message: tail_redacted(&o.stderr, &env.secret_refs()).unwrap_or_else(|| "docker compose ps failed".into()) },
        Err(e) => LocalServerStatus::Error { message: e.message().to_string() },
    }
}

pub async fn status(mgr: &LocalServerManager, dir: &Path) -> LocalServerStatus {
    let starting = mgr.starting.load(Ordering::SeqCst);
    match open_project(dir).await {
        Ok((project, env)) => project_status(&project, &env, starting).await,
        Err(status) => status,
    }
}

/// Write compose.yml (and `.env` the first time), pull, `up -d`, wait for `/api/health`.
/// Returns the status at the end: `running`, or `starting` / `unhealthy` when the server did not
/// pass its healthcheck within [`HEALTH_WAIT`]. A missing or stopped Docker is a status, not an
/// error.
pub async fn start(mgr: &LocalServerManager, dir: &Path) -> CommandResult<LocalServerStatus> {
    start_project(mgr, dir, PROJECT).await
}

pub async fn start_project(mgr: &LocalServerManager, dir: &Path, name: &str) -> CommandResult<LocalServerStatus> {
    let _op = mgr.op.lock().await;
    let Some(docker) = find_docker() else { return Ok(LocalServerStatus::DockerMissing) };
    if let Err(status) = check_engine(&docker).await {
        return Ok(status);
    }
    mgr.starting.store(true, Ordering::SeqCst);
    let _flag = StartingFlag(&mgr.starting);

    create_private_dir(dir)?;
    std::fs::write(dir.join("compose.yml"), COMPOSE_YML).map_err(|e| CommandError::io(format!("could not write compose.yml: {e}")))?;
    let (env, created) = ensure_env(dir, || pick_port(DEFAULT_PORT, port_is_free))?;
    if created {
        log::info!("local server: created its settings in {} (port {})", dir.display(), env.port);
    }
    let project = Project { docker, dir: dir.to_path_buf(), name: name.into() };
    let secrets = env.secret_refs();

    // offline with the images already present is fine: `up` uses them
    let pull = project.compose(&["pull", "--quiet"], PULL_TIMEOUT).await;
    let pull_error = match pull {
        Ok(o) if o.success => None,
        Ok(o) => tail_redacted(&o.stderr, &secrets),
        Err(e) => Some(e.message().to_string()),
    };
    if let Some(e) = &pull_error {
        log::warn!("local server: pulling the images failed, trying the local ones: {e}");
    }

    let up = project.compose(&["up", "-d", "--remove-orphans"], UP_TIMEOUT).await?;
    if !up.success {
        let mut message = tail_redacted(&up.stderr, &secrets).unwrap_or_else(|| "docker compose up failed".into());
        if let Some(p) = pull_error {
            message = format!("{message} (pulling the images failed too: {p})");
        }
        return Err(CommandError::io(message));
    }

    let client = http_client()?;
    let deadline = tokio::time::Instant::now() + HEALTH_WAIT;
    while tokio::time::Instant::now() < deadline {
        if healthy(&client, env.port).await {
            log::info!("local server: running on {}", env.url());
            return Ok(LocalServerStatus::Running { url: env.url(), port: env.port });
        }
        // the server exited or keeps restarting: no point in waiting out the deadline
        if let LocalServerStatus::Unhealthy { detail, .. } = project_status(&project, &env, false).await {
            if detail.as_deref().is_some_and(|d| d.contains("stopped") || d.contains("restarting")) {
                break;
            }
        }
        tokio::time::sleep(HEALTH_POLL).await;
    }
    drop(_flag);
    Ok(project_status(&project, &env, false).await)
}

/// `docker compose stop` (containers and data are kept).
pub async fn stop(mgr: &LocalServerManager, dir: &Path) -> CommandResult<LocalServerStatus> {
    stop_project(mgr, dir, PROJECT).await
}

pub async fn stop_project(mgr: &LocalServerManager, dir: &Path, name: &str) -> CommandResult<LocalServerStatus> {
    let _op = mgr.op.lock().await;
    let (mut project, env) = match open_project(dir).await {
        Ok(p) => p,
        Err(status) => return Ok(status),
    };
    project.name = name.into();
    if project.dir.join("compose.yml").is_file() {
        let out = project.compose(&["stop"], STOP_TIMEOUT).await?;
        if !out.success {
            return Err(CommandError::io(tail_redacted(&out.stderr, &env.secret_refs()).unwrap_or_else(|| "docker compose stop failed".into())));
        }
    }
    Ok(project_status(&project, &env, false).await)
}

/// The setup token from `.env`, only while the server says it has no users yet (`needsSetup`).
pub async fn setup_token(dir: &Path) -> CommandResult<Option<String>> {
    let Some(env) = read_env(dir)? else { return Ok(None) };
    let Some(token) = env.setup_token.clone() else { return Ok(None) };
    let client = http_client()?;
    Ok(if needs_setup(&client, env.port).await == Some(true) { Some(token) } else { None })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compose_file_is_the_deploy_one() {
        assert!(COMPOSE_YML.contains("hive-server:") && COMPOSE_YML.contains("hive-postgres:"));
        assert!(COMPOSE_YML.contains("'${HIVE_BIND:-127.0.0.1}:${HIVE_PORT:-3000}:3560'"), "the server must be published on HIVE_BIND:HIVE_PORT");
        let vars = interpolated_vars(COMPOSE_YML);
        for v in ["POSTGRES_PASSWORD", "HIVE_PORT", "HIVE_BIND", "HIVE_SETUP_TOKEN", "HIVE_PUBLIC_URL", "HIVE_IMAGE_TAG"] {
            assert!(vars.iter().any(|x| x == v), "{v} is interpolated by compose.yml");
        }
    }

    #[test]
    fn parses_compose_ps_ndjson_and_array() {
        let ndjson = r#"{"Command":"\"docker-entrypoint.s…\"","CreatedAt":"2026-12-01 10:00:00 +0100 CET","ExitCode":0,"Health":"healthy","ID":"abc","Image":"pgvector/pgvector:pg17","Name":"hive5-local-hive-postgres-1","Project":"hive5-local","Publishers":null,"Service":"hive-postgres","State":"running","Status":"Up 2 minutes (healthy)"}
{"Command":"\"/usr/local/bin/hive…\"","ExitCode":0,"Health":"starting","ID":"def","Image":"ghcr.io/mateuszpalak/hive5-server:latest","Name":"hive5-local-hive-server-1","Project":"hive5-local","Publishers":[{"URL":"127.0.0.1","TargetPort":3560,"PublishedPort":3000,"Protocol":"tcp"}],"Service":"hive-server","State":"running","Status":"Up 10 seconds (health: starting)"}
"#;
        let entries = parse_ps(ndjson).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1], PsEntry { service: "hive-server".into(), state: "running".into(), health: "starting".into(), exit_code: 0 });

        let array = r#"[{"Service":"hive-server","State":"exited","Health":"","ExitCode":1},{"Service":"hive-postgres","State":"running","Health":"healthy"}]"#;
        let entries = parse_ps(array).unwrap();
        assert_eq!(entries[0].exit_code, 1);
        assert_eq!(entries[1].exit_code, 0);

        assert_eq!(parse_ps("  \n").unwrap(), vec![]);
        assert!(parse_ps("no configuration file provided").is_err());
    }

    fn entry(service: &str, state: &str, health: &str, exit_code: i64) -> PsEntry {
        PsEntry { service: service.into(), state: state.into(), health: health.into(), exit_code }
    }

    #[test]
    fn status_from_containers() {
        let url = "http://127.0.0.1:3001".to_string();
        let pg = entry("hive-postgres", "running", "healthy", 0);
        let running = [pg.clone(), entry("hive-server", "running", "healthy", 0)];
        assert_eq!(compute_status(&running, 3001, false), LocalServerStatus::Running { url: url.clone(), port: 3001 });
        assert_eq!(compute_status(&running, 3001, true), LocalServerStatus::Running { url: url.clone(), port: 3001 });

        let booting = [pg.clone(), entry("hive-server", "running", "starting", 0)];
        assert_eq!(compute_status(&booting, 3001, false), LocalServerStatus::Starting { url: url.clone(), port: 3001 });
        assert_eq!(compute_status(&[], 3001, true), LocalServerStatus::Starting { url: url.clone(), port: 3001 });

        assert_eq!(compute_status(&[], 3001, false), LocalServerStatus::Stopped { port: 3001 });
        let stopped = [entry("hive-postgres", "exited", "", 0), entry("hive-server", "exited", "", 137)];
        assert_eq!(compute_status(&stopped, 3001, false), LocalServerStatus::Stopped { port: 3001 });

        let sick = [pg.clone(), entry("hive-server", "running", "unhealthy", 0)];
        assert!(matches!(compute_status(&sick, 3001, false), LocalServerStatus::Unhealthy { port: 3001, .. }));
        let crashed = [pg.clone(), entry("hive-server", "exited", "", 1)];
        let LocalServerStatus::Unhealthy { detail, .. } = compute_status(&crashed, 3001, false) else { panic!("expected unhealthy") };
        assert_eq!(detail.as_deref(), Some("The server stopped (exit code 1)"));
        assert!(matches!(compute_status(&[pg.clone(), entry("hive-server", "restarting", "", 1)], 3001, false), LocalServerStatus::Unhealthy { .. }));
        assert!(matches!(compute_status(std::slice::from_ref(&pg), 3001, false), LocalServerStatus::Unhealthy { .. }));
    }

    #[test]
    fn status_serializes_as_a_tagged_object() {
        let json = |s: LocalServerStatus| serde_json::to_value(s).unwrap();
        assert_eq!(json(LocalServerStatus::DockerMissing), serde_json::json!({"state": "dockerMissing"}));
        assert_eq!(json(LocalServerStatus::NotSetUp), serde_json::json!({"state": "notSetUp"}));
        assert_eq!(json(LocalServerStatus::DockerNotRunning { detail: None }), serde_json::json!({"state": "dockerNotRunning", "detail": null}));
        assert_eq!(
            json(LocalServerStatus::Running { url: "http://127.0.0.1:3000".into(), port: 3000 }),
            serde_json::json!({"state": "running", "url": "http://127.0.0.1:3000", "port": 3000})
        );
    }

    #[test]
    fn picks_the_first_free_port() {
        assert_eq!(pick_port(3000, |_| true), Some(3000));
        assert_eq!(pick_port(3000, |p| p >= 3003), Some(3003));
        assert_eq!(pick_port(3000, |_| false), None);
        assert_eq!(pick_port(u16::MAX, |_| true), Some(u16::MAX));
        // a real port that is taken is skipped
        let taken = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = taken.local_addr().unwrap().port();
        assert!(!port_is_free(port));
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hive-local-server-{tag}-{}-{}", std::process::id(), random_hex(4).unwrap()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn creates_env_once_with_private_mode_and_valid_secrets() {
        let dir = temp_dir("env");
        let (env, created) = ensure_env(&dir, || Some(3007)).unwrap();
        assert!(created);
        assert_eq!(env.port, 3007);
        assert_eq!(env.url(), "http://127.0.0.1:3007");
        let token = env.setup_token.clone().unwrap();
        assert!(valid_setup_token(&token) && token.len() == SETUP_TOKEN_PREFIX.len() + 48, "{}", token.len());

        let text = std::fs::read_to_string(dir.join(".env")).unwrap();
        let vars = parse_env(&text);
        assert_eq!(vars["HIVE_BIND"], "127.0.0.1");
        assert_eq!(vars["HIVE_PORT"], "3007");
        assert_eq!(vars["HIVE_PUBLIC_URL"], "http://127.0.0.1:3007");
        assert!(vars["POSTGRES_PASSWORD"].len() >= 16 && vars["POSTGRES_PASSWORD"] != "hive");
        assert!(vars["SESSION_SECRET"].len() >= 32);
        assert!(vars.values().all(|v| v.chars().all(|c| c.is_ascii_graphic())), "no quoting needed");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.join(".env")).unwrap().permissions().mode() & 0o777, 0o600);
        }

        // a second start keeps the file (same secrets, same port) and does not pick a port
        let (again, created) = ensure_env(&dir, || panic!("must not pick a port again")).unwrap();
        assert!(!created);
        assert_eq!(again, env);
        assert_eq!(std::fs::read_to_string(dir.join(".env")).unwrap(), text);

        // secrets are masked in error text
        let msg = format!("error: password {} rejected\n", vars["POSTGRES_PASSWORD"]);
        assert_eq!(tail_redacted(&msg, &env.secret_refs()).unwrap(), "error: password *** rejected");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn env_without_a_valid_token_or_port_falls_back() {
        let env = LocalEnv::from_text("# x\nHIVE_PORT=abc\nHIVE_SETUP_TOKEN=hive_setup_short\n");
        assert_eq!(env.port, DEFAULT_PORT);
        assert_eq!(env.setup_token, None);
        let env = LocalEnv::from_text("HIVE_PORT=\"3456\"\nHIVE_SETUP_TOKEN='hive_setup_0123456789abcdefghijkl'\n");
        assert_eq!(env.port, 3456);
        assert_eq!(env.setup_token.as_deref(), Some("hive_setup_0123456789abcdefghijkl"));
        assert!(!valid_setup_token("hive_setup_"));
        assert!(!valid_setup_token("other_0123456789abcdefghijklmnop"));
    }

    #[test]
    fn tail_keeps_the_last_lines() {
        assert_eq!(tail_redacted("a\n\nb\nc\nd\n", &[]).as_deref(), Some("b\nc\nd"));
        assert_eq!(tail_redacted(" \n", &[]), None);
        assert_eq!(tail_redacted(&"x".repeat(2000), &[]).unwrap().len(), 600);
    }

    #[tokio::test]
    async fn runs_with_a_timeout_and_bounded_output() {
        #[cfg(unix)]
        {
            let sh = Path::new("/bin/sh");
            let big = run(sh, &["-c".into(), "head -c 1000000 /dev/zero; echo done >&2".into()], Duration::from_secs(20)).await.unwrap();
            assert!(big.success);
            assert_eq!(big.stdout.len() as u64, MAX_OUTPUT);
            assert_eq!(big.stderr.trim(), "done");
            let slow = run(sh, &["-c".into(), "sleep 30".into()], Duration::from_millis(200)).await.unwrap_err();
            assert!(matches!(slow, CommandError::Timeout { .. }));
            let missing = run(Path::new("/nonexistent/docker"), &[], Duration::from_secs(1)).await.unwrap_err();
            assert!(matches!(missing, CommandError::Io { .. }));
        }
    }

    /// Real Docker, read only: prints what `status` says for a directory that was never set up
    /// (`dockerMissing`, `dockerNotRunning` without access to the engine, otherwise `notSetUp`).
    /// `cargo test real_status -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "needs a real docker CLI"]
    async fn real_status_of_a_new_directory() {
        let dir = temp_dir("status");
        let status = status(&LocalServerManager::default(), &dir).await;
        println!("docker: {:?}\nstatus: {status:?}", find_docker());
        let _ = std::fs::remove_dir_all(&dir);
        assert!(matches!(
            status,
            LocalServerStatus::DockerMissing | LocalServerStatus::ComposeMissing | LocalServerStatus::DockerNotRunning { .. } | LocalServerStatus::NotSetUp
        ));
    }

    /// Real Docker (not part of the normal test run). Needs a server image tagged
    /// `ghcr.io/mateuszpalak/hive5-server:$HIVE_LOCAL_SERVER_IT_TAG` and a usable engine:
    ///
    /// `HIVE_LOCAL_SERVER_IT_TAG=plq526-it cargo test local_server -- --ignored --nocapture`
    ///
    /// Uses its own compose project and directory and removes both (`down -v`) at the end.
    #[tokio::test]
    #[ignore = "needs Docker and a locally built server image"]
    async fn real_docker_start_status_stop() {
        let tag = std::env::var("HIVE_LOCAL_SERVER_IT_TAG").expect("HIVE_LOCAL_SERVER_IT_TAG");
        let name = format!("hive5-local-it-{}", std::process::id());
        let dir = temp_dir("it");
        // first start creates .env; point it at the test image before the containers exist
        let (env, _) = ensure_env(&dir, || pick_port(DEFAULT_PORT, port_is_free)).unwrap();
        let text = std::fs::read_to_string(dir.join(".env")).unwrap().replace("HIVE_IMAGE_TAG=latest", &format!("HIVE_IMAGE_TAG={tag}"));
        std::fs::write(dir.join(".env"), text).unwrap();
        println!("project {name}, dir {}, port {}", dir.display(), env.port);

        let docker = find_docker().expect("docker");
        let project = Project { docker, dir: dir.clone(), name: name.clone() };
        // in a task, so a failed assertion still reaches the cleanup below
        let run_dir = dir.clone();
        let run_name = name.clone();
        let result = tokio::spawn(async move {
            let (dir, name) = (run_dir, run_name);
            let mgr = LocalServerManager::default();
            let started = start_project(&mgr, &dir, &name).await.unwrap();
            println!("start -> {started:?}");
            assert_eq!(started, LocalServerStatus::Running { url: env.url(), port: env.port });
            let project = Project { docker: find_docker().unwrap(), dir: dir.clone(), name: name.clone() };
            assert_eq!(project_status(&project, &env, false).await, started);
            let token = setup_token(&dir).await.unwrap();
            assert_eq!(token, env.setup_token, "a fresh server needs setup and hands out the token from .env");
            let stopped = stop_project(&mgr, &dir, &name).await.unwrap();
            println!("stop -> {stopped:?}");
            assert_eq!(stopped, LocalServerStatus::Stopped { port: env.port });
            assert_eq!(setup_token(&dir).await.unwrap(), None, "no token while the server does not answer");
            // the data survives a stop: a second start reuses .env and the volumes
            let again = start_project(&mgr, &dir, &name).await.unwrap();
            println!("start again -> {again:?}");
            assert_eq!(again, LocalServerStatus::Running { url: env.url(), port: env.port });
        })
        .await;
        let down = project.compose(&["down", "-v", "--remove-orphans"], STOP_TIMEOUT).await.unwrap();
        println!("down -v: {}", down.success);
        let _ = std::fs::remove_dir_all(&dir);
        if let Err(e) = result {
            std::panic::resume_unwind(e.into_panic());
        }
    }
}
