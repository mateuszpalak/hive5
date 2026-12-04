//! `/ws/runner` client (protocol v2 with v1 fallback): connection, reconnect with backoff,
//! job → session mapping, session events → run messages with per-run seq and outbox.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::Message;

use crate::agent::input::sanitize_name;
use crate::daemon::{ApproveParams, Daemon};
use crate::error::{ErrorReason, RpcError};
use crate::protocol::{ServerContract, SERVER_CONTRACT_REVISION};
use crate::runner::outbox::{KeptRun, Outbox, RunState, RunsFile};
use crate::runner::{RunnerConfig, RunnerShared, RUNNER_PROTOCOL};
use crate::types::*;

const TEXT_COALESCE: Duration = Duration::from_millis(50);
const PING_EVERY: Duration = Duration::from_secs(25);
const HELLO_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_DOWNLOAD: usize = 25 * 1024 * 1024;
/// PLQ-617: how often kept worktrees are checked for the end of their resume window
const KEPT_SWEEP_EVERY: Duration = Duration::from_secs(5);
/// PLQ-617: the longest resume window a job may ask for (the longest choice is 7 days)
const MAX_RESUME_WINDOW_MS: u64 = 8 * 24 * 3_600_000;

/// Log what the server announced about its REST/WS contract (PLQ-421 / PLQ-424). A mismatch is
/// a warning only: the runner protocol (`protocol` / `features`) is what the runner relies on.
fn log_server_contract(hello: &Value) {
    match crate::protocol::server_contract(hello) {
        ServerContract::Same { capabilities } => {
            tracing::info!(revision = SERVER_CONTRACT_REVISION, capabilities = capabilities.len(), "Hive5 server contract matches")
        }
        ServerContract::Different { server, capabilities } => tracing::warn!(
            server_revision = server,
            expected_revision = SERVER_CONTRACT_REVISION,
            capabilities = ?capabilities,
            "Hive5 server speaks another contract revision; the runner keeps working with the negotiated runner protocol (update Hive5 Core or the server)"
        ),
        ServerContract::Unknown => tracing::info!("Hive5 server announces no contract revision (built before PLQ-421)"),
    }
}

pub struct Connection {
    pub url: String,
    pub server: String,
    pub token: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobProject {
    id: String,
    name: Option<String>,
}

/// PLQ-455 (D36): the repository the server routed the run to (`RunnerJob.repo`)
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobRepo {
    id: String,
    project_id: Option<String>,
    name: Option<String>,
    slug: Option<String>,
    /// "owner/repo" on GitHub: guards the project-key fallback against another working copy
    github_repo: Option<String>,
    #[serde(default)]
    primary: bool,
}

/// "owner/repo" (lowercase) of a GitHub remote URL (`https://github.com/o/r(.git)`,
/// `git@github.com:o/r.git`, `ssh://git@github.com/o/r`); None for any other host.
fn github_slug(url: &str) -> Option<String> {
    let url = url.trim();
    let rest = url.strip_prefix("git@github.com:").or_else(|| url.split_once("github.com/").map(|(_, r)| r))?;
    let rest = rest.trim_end_matches('/');
    let rest = rest.strip_suffix(".git").unwrap_or(rest);
    let mut parts = rest.split('/');
    let (owner, name) = (parts.next()?, parts.next()?);
    if owner.is_empty() || name.is_empty() || parts.next().is_some() {
        return None;
    }
    Some(format!("{owner}/{name}").to_lowercase())
}

/// The `origin` URL of the git repository at `path`, read from `.git/config` (no process); None
/// when it is not a plain checkout or has no origin.
fn origin_url(path: &str) -> Option<String> {
    let config = std::fs::read_to_string(std::path::Path::new(path).join(".git").join("config")).ok()?;
    let mut in_origin = false;
    for line in config.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_origin = line.replace(' ', "") == "[remote\"origin\"]";
        } else if in_origin {
            if let Some((key, value)) = line.split_once('=') {
                if key.trim() == "url" {
                    return Some(value.trim().to_string());
                }
            }
        }
    }
    None
}

/// Where a job's working copy is on this device (PLQ-455, D36). The server routes the repository;
/// the device never picks one itself. A routed repository maps through `repos`, and only the
/// project's primary repository falls back to the old per-project key. Without a routed
/// repository the project key is used, as before. `Ok(None)` = no mapping configured;
/// `Err` = a routed repository has no local path.
///
/// The primary repository can change after a device mapped the project (D36). The fallback is
/// therefore refused when the project path is a GitHub checkout of another repository than the
/// routed one (`origin_of` reads its `origin`), so an agent never works in the wrong repository.
fn mapped_path(
    projects: &BTreeMap<String, String>,
    repos: &BTreeMap<String, String>,
    project_id: Option<&str>,
    repo: Option<&JobRepo>,
    origin_of: impl Fn(&str) -> Option<String>,
) -> Result<Option<String>, String> {
    let project_key = |id: Option<&str>| id.and_then(|id| projects.get(id)).cloned();
    match repo {
        Some(r) => {
            if let Some(path) = repos.get(&r.id) {
                return Ok(Some(path.clone()));
            }
            let name = r.name.clone().or_else(|| r.slug.clone()).unwrap_or_else(|| r.id.clone());
            if r.primary {
                if let Some(path) = project_key(project_id.or(r.project_id.as_deref())) {
                    let expected = r.github_repo.as_deref().and_then(|g| github_slug(&format!("github.com/{g}")));
                    let actual = origin_of(&path).as_deref().and_then(github_slug);
                    if let (Some(expected), Some(actual)) = (expected, actual) {
                        if expected != actual {
                            return Err(format!(
                                "The project path {path} is a different repository ({actual}) than {name} ({expected}). Set the path of repository {name} in the Hive5 app (Device → Projects)"
                            ));
                        }
                    }
                    return Ok(Some(path));
                }
            }
            Err(format!("No local path for repository {name}. Set it in the Hive5 app (Device → Projects)"))
        }
        None => Ok(project_key(project_id)),
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobMcp {
    url: String,
    token: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobAttachment {
    name: String,
    mime_type: String,
    url: String,
    sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    run_id: String,
    agent_id: String,
    org_id: String,
    acting_user_id: String,
    prompt: String,
    system_prompt: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    #[serde(default)]
    permission_mode: PermissionMode,
    project_id: Option<String>,
    resume_session_id: Option<String>,
    project: Option<JobProject>,
    /// PLQ-455: routed repository (feature `repo_paths`)
    repo: Option<JobRepo>,
    workspace: Option<String>,
    mcp: Option<JobMcp>,
    attachments: Option<Vec<JobAttachment>>,
    max_turns: Option<u32>,
    system_prompt_mode: Option<SystemPromptMode>,
    idempotency_key: Option<String>,
    /// server-provided message for resuming a turn a daemon restart interrupted; without it the
    /// run ends `interrupted` and waits for the person's "Continue" on the server (PLQ-436)
    recovery_prompt: Option<String>,
    /// `claude_session`: work in the directory the resumed Claude Code conversation was started
    /// in (an imported CLI conversation, §18) instead of a project mapping
    cwd_source: Option<String>,
    /// guard hooks (Hive5 PLAN §15.1 p.4)
    guards: Option<crate::types::GuardSpec>,
    /// PLQ-555 (feature `egress_proxy`): the session's `isolation.network` (the egress allowlist, §9.7);
    /// with feature `egress_mcp` (PLQ-560) its `mcpOrigins` pin the origin of `mcp.url`
    network: Option<crate::types::NetworkPolicy>,
    /// PLQ-554 (D53): the device's sandbox settings; absent (older servers) = on, no extra paths
    sandbox: Option<crate::runner::sandbox::JobSandbox>,
    /// PLQ-617 (feature `resume_window`, D67 c1): how long a parallel run's worktree stays after
    /// the run ends (the payer's resume window); absent or 0 = removed at once, as before
    resume_window_ms: Option<u64>,
    /// PLQ-617: this job continues that run in the same session: it works in the worktree the run
    /// kept, when there is one (otherwise where any job of its project works)
    continues_run_id: Option<String>,
    /// PLQ-595 (feature `private_retention`, D11, D67 c1): the run belongs to a private
    /// conversation (DM / group DM): it works in the conversation's own scratch folder and its
    /// content on the device (session, scratch folder, worktree) goes when its resume window ends
    private_conversation: Option<JobPrivateConversation>,
}

/// PLQ-595: `RunnerJob.privateConversation`
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobPrivateConversation {
    channel_id: String,
}

enum Outcome {
    Stop(&'static str, Option<String>),
    Reconnect(Option<String>),
}

struct StartDone {
    run_id: String,
    /// the session id and the sandbox it got (`bwrap` | `seatbelt` | `none`)
    result: Result<(String, String), (&'static str, String)>,
    /// PLQ-572: the worktree snapshot taken before the session started (`run.snapshot`)
    snapshot: Option<(String, crate::review_git::StartSnapshot)>,
}

struct Runner {
    d: Arc<Daemon>,
    shared: Arc<RunnerShared>,
    conn: Connection,
    cfg: RunnerConfig,
    runs: RunsFile,
    runs_path: PathBuf,
    outbox: Outbox,
    protocol: u32,
    ws_tx: Option<mpsc::UnboundedSender<Message>>,
    pending_text: HashMap<String, (String, Instant)>,
    /// runs whose session is still being started: their session events wait here until
    /// `run.accepted` is sent, so the server never sees a run message before the acceptance
    starting: HashMap<String, Vec<Arc<CoreEvent>>>,
    start_tx: mpsc::UnboundedSender<StartDone>,
    dirty: bool,
    /// the server takes `local.sessions` (herdr import, §17)
    local_sessions: bool,
    /// the server may ask for the device's Claude Code conversations (§18)
    claude_sessions: bool,
    /// the server relays live views / typing for herdr sessions (`local.attach`, §17.8)
    local_live: bool,
    /// the server takes Orca's sessions (`local.sessions` with `source: "orca"`, §17.9)
    local_orca: bool,
    /// the server takes Rex's sessions (`local.sessions` with `source: "rex"`, §17.10)
    local_rex: bool,
    /// the server relays live views of Orca terminals (`local_sessions_orca_live`, PLQ-545)
    local_orca_live: bool,
    /// the server hands tasks to Orca when a person asks (`orca.handoff`, PLQ-546)
    orca_handoff: bool,
    /// the server keeps result reviews of device runs (`run.snapshot`, `review.git`, PLQ-572)
    result_snapshots: bool,
    /// PLQ-576: the server takes `device.providers` (this device's provider logins)
    provider_status: bool,
    /// PLQ-589: the server drives a provider login on this device (`provider.login.*`, §10.10)
    provider_login: bool,
    /// PLQ-617: the server sends resume windows and `run.release` (§10.3)
    resume_window: bool,
    /// PLQ-595: the server marks runs of private conversations (`job.privateConversation`)
    private_retention: bool,
    /// the provider login running on this device (at most one; it ends with the connection)
    logins: Arc<crate::provider_login::Logins>,
    /// server attach id → daemon live attachment id (owner `runner`)
    live: Arc<std::sync::Mutex<HashMap<String, String>>>,
}

/// One tool's switches from `device.settings`: `integrations.<tool>` (servers since PLQ-543), else
/// the top-level `<tool>` field older servers send (herdr only).
fn device_settings_for(msg: &Value, tool: &str) -> Option<crate::workspace::IntegrationSettings> {
    let parse = |v: &Value| serde_json::from_value::<crate::workspace::IntegrationSettings>(v.clone()).ok();
    msg.get("integrations").and_then(|i| i.get(tool)).and_then(parse).or_else(|| msg.get(tool).and_then(parse))
}

/// owner of the live herdr attachments the server asked for
const LIVE_OWNER: &str = "runner";

pub async fn run(d: Arc<Daemon>, shared: Arc<RunnerShared>, mut stop: watch::Receiver<bool>, conn: Connection) {
    let runs_path = d.paths.runner_dir().join("runs.json");
    let outbox = match Outbox::open(&d.paths.runner_dir().join("outbox")) {
        Ok(o) => o,
        Err(e) => {
            shared.set_state("offline", Some(format!("Cannot open the runner queue: {e}")));
            return;
        }
    };
    let runs = RunsFile::load(&runs_path);
    let mut labels = Labels::new();
    labels.insert("hive.source".into(), "runner".into());
    let from = if runs.cursor > 0 && runs.cursor <= d.bus.head_seq() { Some(runs.cursor) } else { None };
    let sub = d
        .bus
        .subscribe_internal(EventFilter { from_seq: from, labels: Some(labels.clone()), ..Default::default() })
        .or_else(|_| d.bus.subscribe_internal(EventFilter { labels: Some(labels), ..Default::default() }));
    let Ok((sub_id, mut bus_rx)) = sub else { return };
    let (start_tx, mut start_rx) = mpsc::unbounded_channel();
    let mut r = Runner {
        cfg: RunnerConfig::load(&d.paths),
        d,
        shared,
        conn,
        runs,
        runs_path,
        outbox,
        protocol: RUNNER_PROTOCOL,
        ws_tx: None,
        pending_text: HashMap::new(),
        starting: HashMap::new(),
        start_tx,
        dirty: false,
        local_sessions: false,
        claude_sessions: false,
        local_live: false,
        local_orca: false,
        local_rex: false,
        local_orca_live: false,
        orca_handoff: false,
        result_snapshots: false,
        provider_status: false,
        provider_login: false,
        resume_window: false,
        private_retention: false,
        logins: Arc::default(),
        live: Arc::default(),
    };
    r.update_active();
    // PLQ-617: windows that ended while the daemon was down
    r.sweep_kept();
    let mut backoff = Duration::from_secs(1);
    let mut parked: Option<(&'static str, Option<String>)> = None;
    let mut sweep = tokio::time::interval(KEPT_SWEEP_EVERY);
    loop {
        if *stop.borrow() {
            break;
        }
        if let Some((state, err)) = parked.clone() {
            // no reconnects (unauthorized / revoked / replaced): keep recording run events
            r.shared.set_state(state, err);
            tokio::select! {
                Some(ev) = bus_rx.recv() => r.on_event(&ev).await,
                Some(done) = start_rx.recv() => r.on_start_done(done).await,
                _ = sweep.tick() => r.sweep_kept(),
                _ = stop.changed() => {}
            }
            r.save_if_dirty();
            continue;
        }
        r.shared.set_state("connecting", None);
        r.cfg = RunnerConfig::load(&r.d.paths);
        let outcome = match connect(&r.conn).await {
            Ok(ws) => {
                backoff = Duration::from_secs(1);
                r.session(ws, &mut bus_rx, &mut start_rx, &mut stop).await
            }
            Err(ConnectError::Unauthorized) => Outcome::Stop("unauthorized", Some("The server rejected the device token".into())),
            Err(ConnectError::Other(e)) => Outcome::Reconnect(Some(e)),
        };
        r.ws_tx = None;
        match outcome {
            Outcome::Stop(state, err) => parked = Some((state, err)),
            Outcome::Reconnect(err) => {
                if *stop.borrow() {
                    break;
                }
                r.shared.set_state("offline", err);
                let jitter = rand::thread_rng().gen_range(0.8..1.2);
                let wait = backoff.mul_f64(jitter);
                backoff = (backoff * 2).min(Duration::from_secs(30));
                let until = Instant::now() + wait;
                loop {
                    tokio::select! {
                        _ = tokio::time::sleep_until(until) => break,
                        Some(ev) = bus_rx.recv() => r.on_event(&ev).await,
                        Some(done) = start_rx.recv() => r.on_start_done(done).await,
                        _ = stop.changed() => break,
                    }
                }
                r.save_if_dirty();
            }
        }
    }
    r.flush_all_text();
    r.save();
    r.d.bus.unsubscribe(&sub_id, None);
    r.shared.set_state("disabled", None);
}

enum ConnectError {
    Unauthorized,
    Other(String),
}

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect(c: &Connection) -> Result<Ws, ConnectError> {
    let mut req = c.url.as_str().into_client_request().map_err(|e| ConnectError::Other(e.to_string()))?;
    let auth = HeaderValue::from_str(&format!("Bearer {}", c.token)).map_err(|_| ConnectError::Other("invalid token".into()))?;
    req.headers_mut().insert("Authorization", auth);
    req.headers_mut().insert("User-Agent", HeaderValue::from_static(concat!("hive5-core/", env!("CARGO_PKG_VERSION"))));
    match tokio::time::timeout(Duration::from_secs(20), tokio_tungstenite::connect_async(req)).await {
        Err(_) => Err(ConnectError::Other("Timed out connecting to the server".into())),
        Ok(Err(tokio_tungstenite::tungstenite::Error::Http(resp))) if resp.status() == 401 || resp.status() == 403 => Err(ConnectError::Unauthorized),
        Ok(Err(e)) => Err(ConnectError::Other(format!("No connection to the server: {e}"))),
        Ok(Ok((ws, _))) => Ok(ws),
    }
}

impl Runner {
    async fn session(
        &mut self,
        ws: Ws,
        bus_rx: &mut mpsc::UnboundedReceiver<Arc<CoreEvent>>,
        start_rx: &mut mpsc::UnboundedReceiver<StartDone>,
        stop: &mut watch::Receiver<bool>,
    ) -> Outcome {
        let (mut sink, mut stream) = ws.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
        let writer = tokio::spawn(async move {
            while let Some(m) = rx.recv().await {
                let close = matches!(m, Message::Close(_));
                if sink.send(m).await.is_err() || close {
                    break;
                }
            }
            let _ = sink.close().await;
        });
        // server hello first
        let hello = tokio::time::timeout(HELLO_TIMEOUT, async {
            while let Some(m) = stream.next().await {
                match m {
                    Ok(Message::Text(t)) => {
                        if let Ok(v) = serde_json::from_str::<Value>(&t) {
                            if v.get("t").and_then(Value::as_str) == Some("hello") {
                                return Ok(v);
                            }
                        }
                    }
                    Ok(Message::Close(f)) => return Err(f.map(|f| (u16::from(f.code), f.reason.to_string()))),
                    Ok(_) => {}
                    Err(_) => return Err(None),
                }
            }
            Err(None)
        })
        .await;
        let hello = match hello {
            Ok(Ok(v)) => v,
            Ok(Err(Some((code, reason)))) => {
                writer.abort();
                return close_outcome(code, &reason);
            }
            _ => {
                writer.abort();
                return Outcome::Reconnect(Some("The server did not say hello".into()));
            }
        };
        log_server_contract(&hello);
        let server_proto = hello.get("protocol").and_then(Value::as_u64).unwrap_or(1) as u32;
        self.protocol = server_proto.clamp(1, RUNNER_PROTOCOL);
        let protocol = self.protocol;
        let server_has = |name: &str| protocol >= 2 && hello.get("features").and_then(Value::as_array).is_some_and(|f| f.iter().any(|x| x == name));
        self.local_sessions = server_has("local_sessions");
        self.claude_sessions = server_has("claude_sessions");
        self.local_live = server_has("local_sessions") && server_has("local_sessions_live");
        self.local_orca = server_has("local_sessions") && server_has("local_sessions_orca");
        self.local_rex = server_has("local_sessions") && server_has("local_sessions_rex");
        self.local_orca_live = self.local_live && self.local_orca && server_has("local_sessions_orca_live");
        self.orca_handoff = server_has("orca_handoff");
        self.result_snapshots = server_has("result_snapshots");
        self.provider_status = server_has("provider_status");
        self.provider_login = server_has("provider_login");
        self.resume_window = server_has("resume_window");
        self.private_retention = server_has("private_retention");
        if let Some(id) = hello.get("deviceId").and_then(Value::as_str) {
            self.shared.set_device(id);
            if self.cfg.device_id.as_deref() != Some(id) {
                self.cfg.device_id = Some(id.to_string());
                let _ = self.cfg.save(&self.d.paths);
            }
        }
        self.ws_tx = Some(tx.clone());
        let mut mine = json!({"t": "hello", "runnerVersion": VERSION, "os": crate::runner::pairing::os_name()});
        if self.protocol >= 2 {
            let active: Vec<Value> = self.runs.runs.values().map(|r| json!({"runId": r.run_id, "lastSeq": r.seq, "finished": r.finished})).collect();
            mine["protocol"] = json!(RUNNER_PROTOCOL);
            mine["features"] = json!([
                "seq",
                "resume",
                "approvals",
                "steer",
                "attachments",
                "mcp",
                "local_sessions",
                "claude_sessions",
                "local_sessions_live",
                "repo_paths",
                "local_sessions_orca",
                "egress_proxy",
                "local_sessions_rex",
                "local_sessions_orca_live",
                "sandbox_settings",
                "egress_mcp",
                "orca_handoff",
                "judge",
                "result_snapshots",
                "provider_status",
                "provider_login",
                "resume_window",
                "private_retention"
            ]);
            // PLQ-554: what a job with the sandbox on gets here (the device page shows it)
            let sb = crate::runner::sandbox::status(self.d.cfg.isolation.sandbox, &self.d.caps);
            mine["sandbox"] = json!({"kind": sb.kind, "reason": sb.reason});
            mine["activeRuns"] = json!(active);
            mine["maxConcurrentRuns"] = json!(self.cfg.max_runs());
        } else {
            // a v1 server cannot resume: runs it does not know any more are abandoned
            let ids: Vec<String> = self.runs.runs.keys().cloned().collect();
            for id in ids {
                self.abandon(&id).await;
            }
        }
        self.send(mine);
        self.shared.set_state("online", None);
        let mut herdr_rx = self.d.herdr.subscribe();
        herdr_rx.mark_unchanged();
        let mut orca_rx = self.d.orca.subscribe();
        orca_rx.mark_unchanged();
        let mut rex_rx = self.d.rex.subscribe();
        rex_rx.mark_unchanged();
        self.send_local_sessions();
        self.send_orca_sessions();
        self.send_rex_sessions();
        let mut ping = tokio::time::interval(PING_EVERY);
        ping.tick().await;
        // PLQ-576: the provider logins right away (the first tick), then every 15 minutes
        let mut providers = tokio::time::interval(crate::provider_status::REPORT_EVERY);
        // PLQ-617: kept worktrees whose resume window ended
        let mut sweep = tokio::time::interval(KEPT_SWEEP_EVERY);
        // PLQ-587: and whenever `providers.report` asks (the desktop app just signed in)
        let shared = self.shared.clone();
        let outcome = loop {
            let flush_at = self.pending_text.values().map(|(_, at)| *at).min();
            tokio::select! {
                m = stream.next() => match m {
                    Some(Ok(Message::Text(t))) => {
                        if let Ok(v) = serde_json::from_str::<Value>(&t) {
                            self.on_server(v).await;
                        }
                    }
                    Some(Ok(Message::Close(f))) => {
                        break match f {
                            Some(f) => close_outcome(u16::from(f.code), &f.reason),
                            None => Outcome::Reconnect(None),
                        };
                    }
                    Some(Ok(_)) => {}
                    Some(Err(e)) => break Outcome::Reconnect(Some(format!("Connection lost: {e}"))),
                    None => break Outcome::Reconnect(None),
                },
                Some(ev) = bus_rx.recv() => self.on_event(&ev).await,
                Some(done) = start_rx.recv() => self.on_start_done(done).await,
                _ = sleep_opt(flush_at) => self.flush_due_text(),
                _ = ping.tick() => self.send(json!({"t": "ping"})),
                _ = sweep.tick() => self.sweep_kept(),
                _ = providers.tick(), if self.provider_status => self.report_providers(),
                _ = shared.report_providers.notified(), if self.provider_status => self.report_providers(),
                Ok(()) = herdr_rx.changed() => self.send_local_sessions(),
                Ok(()) = orca_rx.changed() => self.send_orca_sessions(),
                Ok(()) = rex_rx.changed() => self.send_rex_sessions(),
                _ = stop.changed() => {
                    if *stop.borrow() {
                        let _ = tx.send(Message::Close(None));
                        break Outcome::Stop("disabled", None);
                    }
                }
            }
            self.save_if_dirty();
        };
        self.ws_tx = None;
        // a provider login belongs to this connection: nobody can finish it once the server is gone
        self.logins.cancel_all();
        // live herdr views belong to this connection: the server forgets them when it drops
        self.d.herdr_live.close_owner(LIVE_OWNER);
        self.live.lock().unwrap_or_else(|e| e.into_inner()).clear();
        drop(tx);
        let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
        outcome
    }

    /// PLQ-576 (§10.9): this device's provider logins → server, off the event loop (the CLI may
    /// take a while); the task holds the sender only until it answers (at most 20 s)
    fn report_providers(&self) {
        let (d, tx) = (self.d.clone(), self.ws_tx.clone());
        tokio::spawn(async move {
            if let (Some(msg), Some(tx)) = (crate::provider_status::report(&d).await, tx) {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    /// herdr sessions of this computer → server (snapshot, §17)
    fn send_local_sessions(&self) {
        if !self.local_sessions {
            return;
        }
        let snap = self.d.herdr.snapshot();
        self.send(json!({"t": "local.sessions", "source": crate::herdr::ID, "available": snap.available, "sessions": snap.sessions, "error": snap.error}));
    }

    /// Orca sessions of this computer → server (snapshot, §17.9); only to servers that know Orca
    fn send_orca_sessions(&self) {
        if !self.local_orca {
            return;
        }
        let snap = self.d.orca.snapshot();
        let version = self.d.orca.version();
        self.send(json!({"t": "local.sessions", "source": crate::workspace::orca::ID, "available": snap.available, "sessions": snap.sessions, "error": snap.error, "version": version}));
    }

    /// Rex sessions of this computer → server (snapshot, §17.10); only to servers that know Rex
    fn send_rex_sessions(&self) {
        if !self.local_rex {
            return;
        }
        let snap = self.d.rex.snapshot();
        let version = self.d.rex.version();
        self.send(json!({"t": "local.sessions", "source": crate::workspace::rex::ID, "available": snap.available, "sessions": snap.sessions, "error": snap.error, "version": version}));
    }

    fn send(&self, msg: Value) {
        if let Some(tx) = &self.ws_tx {
            let _ = tx.send(Message::Text(msg.to_string().into()));
        }
    }

    fn save(&mut self) {
        self.runs.daemon_id = Some(self.d.daemon_id.clone());
        self.runs.save(&self.runs_path);
        self.dirty = false;
    }

    fn save_if_dirty(&mut self) {
        if self.dirty {
            self.save();
        }
    }

    fn update_active(&self) {
        self.shared.set_active(self.runs.runs.values().filter(|r| !r.finished).count() as u32);
    }

    /// Send a run message: v2 assigns the per-run seq and records it in the outbox first.
    fn emit_run(&mut self, run_id: &str, mut msg: Value) -> Option<u64> {
        let v2 = self.protocol >= 2;
        let run = self.runs.runs.get_mut(run_id)?;
        let mut seq = None;
        if v2 {
            run.seq += 1;
            msg["seq"] = json!(run.seq);
            seq = Some(run.seq);
            if let Err(e) = self.outbox.append(run_id, &msg) {
                tracing::warn!(error = %e, run = run_id, "outbox append failed");
            }
            self.dirty = true;
        }
        self.send(msg);
        seq
    }

    // ---- session events → run messages -------------------------------------------------------

    fn run_of(&self, ev: &CoreEvent) -> Option<String> {
        let sid = ev.session_id.as_deref()?;
        let s = self.d.get(sid).ok()?;
        let run_id = s.lock().info.labels.get("hive.runId").cloned()?;
        self.runs.runs.get(&run_id).filter(|r| !r.finished).map(|_| run_id)
    }

    async fn on_event(&mut self, ev: &Arc<CoreEvent>) {
        if ev.seq > self.runs.cursor {
            self.runs.cursor = ev.seq;
            self.dirty = true;
        }
        let Some(run_id) = self.run_of(ev) else { return };
        if let Some(held) = self.starting.get_mut(&run_id) {
            // the session's first events can overtake its `StartDone`: hold them until accepted
            held.push(ev.clone());
            return;
        }
        if let Some(r) = self.runs.runs.get_mut(&run_id) {
            if r.session_id.is_none() {
                r.session_id = ev.session_id.clone();
            }
        }
        match ev.kind.as_str() {
            "agent.event" => {
                let event = ev.data.get("event").cloned().unwrap_or(Value::Null);
                if event.get("type").and_then(Value::as_str) == Some("text_delta") {
                    let text = event.get("text").and_then(Value::as_str).unwrap_or("");
                    let entry = self.pending_text.entry(run_id).or_insert_with(|| (String::new(), Instant::now() + TEXT_COALESCE));
                    entry.0.push_str(text);
                    return;
                }
                self.flush_text(&run_id);
                self.emit_run(&run_id, json!({"t": "run.event", "runId": run_id, "event": event}));
            }
            "approval.requested" => {
                self.flush_text(&run_id);
                let a = ev.data.get("approval").cloned().unwrap_or(Value::Null);
                let request_id = a.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
                if self.protocol >= 2 {
                    let mut msg = json!({
                        "t": "run.approval.request", "runId": run_id, "requestId": request_id,
                        "tool": a.get("tool").cloned().unwrap_or(json!("")), "input": a.get("input").cloned().unwrap_or(json!({})),
                        "title": a.get("title").cloned().unwrap_or(json!("Approval request")),
                    });
                    if let Some(detail) = a.get("detail").and_then(Value::as_str) {
                        msg["detail"] = json!(crate::util::truncate_chars(detail, 20_000));
                    }
                    self.emit_run(&run_id, msg);
                } else if let Some(sid) = ev.session_id.clone() {
                    let _ = self.d.approve(ApproveParams {
                        session_id: sid,
                        request_id,
                        decision: "deny".into(),
                        message: Some("The server does not support approvals from the device".into()),
                        updated_input: None,
                        decided_by: Some("hive5-core-runner".into()),
                    });
                }
            }
            "agent.turn.finished" => {
                self.flush_text(&run_id);
                let status = ev.data.get("status").and_then(Value::as_str).unwrap_or("failed");
                let interrupted = status == "interrupted";
                if interrupted && self.runs.runs.get(&run_id).is_some_and(|r| r.recovery) {
                    return; // the recovery turn follows and reports run.done
                }
                let status = match status {
                    "succeeded" => "succeeded",
                    "cancelled" => "cancelled",
                    _ => "failed",
                };
                let mut msg = json!({
                    "t": "run.done", "runId": run_id, "status": status,
                    "result": ev.data.get("result").cloned().unwrap_or(Value::Null),
                    "error": ev.data.get("error").cloned().unwrap_or(Value::Null),
                    "providerSessionId": ev.data.get("claudeSessionId").cloned().unwrap_or(Value::Null),
                    "usage": ev.data.get("usage").cloned().unwrap_or(Value::Null),
                });
                if interrupted {
                    // PLQ-436: no recovery turn; the server parks the run until "Continue"
                    msg["reason"] = json!("restart");
                }
                self.finish_run(&run_id, msg, ev.session_id.clone());
            }
            "session.exited" => {
                self.flush_text(&run_id);
                let msg = json!({"t": "run.done", "runId": run_id, "status": "failed", "result": null, "error": "The agent session ended before the end of the run", "providerSessionId": null, "usage": null});
                self.finish_run(&run_id, msg, None);
            }
            _ => {}
        }
    }

    fn finish_run(&mut self, run_id: &str, msg: Value, kill_session: Option<String>) {
        let seq = self.emit_run(run_id, msg);
        let v2 = self.protocol >= 2;
        if let Some(r) = self.runs.runs.get_mut(run_id) {
            r.finished = true;
            r.done_seq = seq;
        }
        if !v2 {
            self.runs.runs.remove(run_id);
            self.outbox.remove(run_id);
        }
        self.dirty = true;
        self.update_active();
        self.cleanup_run(run_id, kill_session, true);
    }

    fn flush_text(&mut self, run_id: &str) {
        if let Some((text, _)) = self.pending_text.remove(run_id) {
            if !text.is_empty() {
                self.emit_run(run_id, json!({"t": "run.event", "runId": run_id, "event": {"type": "text_delta", "text": text}}));
            }
        }
    }

    fn flush_due_text(&mut self) {
        let now = Instant::now();
        let due: Vec<String> = self.pending_text.iter().filter(|(_, (_, at))| *at <= now).map(|(k, _)| k.clone()).collect();
        for id in due {
            self.flush_text(&id);
        }
    }

    fn flush_all_text(&mut self) {
        let ids: Vec<String> = self.pending_text.keys().cloned().collect();
        for id in ids {
            self.flush_text(&id);
        }
    }

    // ---- server messages ---------------------------------------------------------------------

    async fn on_server(&mut self, v: Value) {
        let t = v.get("t").and_then(Value::as_str).unwrap_or("");
        let run_id = v.get("runId").and_then(Value::as_str).unwrap_or("").to_string();
        let session_of = |r: &Runner| r.runs.runs.get(&run_id).and_then(|x| x.session_id.clone());
        match t {
            "run.start" => match serde_json::from_value::<Job>(v.get("job").cloned().unwrap_or(Value::Null)) {
                Ok(job) => self.start_job(job),
                Err(e) => {
                    let rid = v.pointer("/job/runId").and_then(Value::as_str).unwrap_or("");
                    if !rid.is_empty() {
                        self.send(json!({"t": "run.rejected", "runId": rid, "code": "invalid_job", "message": format!("Invalid job: {e}")}));
                    }
                }
            },
            "run.steer" => {
                if let Some(sid) = session_of(self) {
                    let text = v.get("text").and_then(Value::as_str).unwrap_or("").to_string();
                    if let Err(e) = self.d.send(SessionSendParams { session_id: sid, text, mode: Some(SendMode::Steer), attachments: None, enter: None }).await
                    {
                        tracing::warn!(error = %e, run = %run_id, "steer failed");
                    }
                }
            }
            // PLQ-617 (§10.3): "End": the run's resume window ends now
            "run.release" => self.release_kept(&run_id),
            "run.interrupt" => {
                if let Some(sid) = session_of(self) {
                    let _ = self.d.interrupt(&sid, v.get("reason").and_then(Value::as_str).map(str::to_string)).await;
                }
            }
            "run.approval.decision" => {
                if let Some(sid) = session_of(self) {
                    let r = self.d.approve(ApproveParams {
                        session_id: sid,
                        request_id: v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string(),
                        decision: if v.get("decision").and_then(Value::as_str) == Some("allow") { "allow".into() } else { "deny".into() },
                        message: v.get("message").and_then(Value::as_str).map(str::to_string),
                        updated_input: None,
                        decided_by: Some("hive-server".into()),
                    });
                    if let Err(e) = r {
                        tracing::debug!(error = %e, "approval decision ignored");
                    }
                }
            }
            "run.ack" => {
                let seq = v.get("seq").and_then(Value::as_u64).unwrap_or(0);
                let mut forget = false;
                if let Some(r) = self.runs.runs.get_mut(&run_id) {
                    if seq > r.acked {
                        r.acked = seq;
                        let _ = self.outbox.ack(&run_id, seq);
                        self.dirty = true;
                    }
                    forget = r.finished && r.done_seq.is_some_and(|d| r.acked >= d);
                }
                if forget {
                    self.runs.runs.remove(&run_id);
                    self.outbox.remove(&run_id);
                    self.update_active();
                }
            }
            "run.resume" => {
                let action = v.get("action").and_then(Value::as_str).unwrap_or("abandon");
                let last = v.get("lastSeq").and_then(Value::as_u64).unwrap_or(0);
                if action == "resume" {
                    if let Some(r) = self.runs.runs.get_mut(&run_id) {
                        if last > r.acked {
                            r.acked = last;
                            let _ = self.outbox.ack(&run_id, last);
                            self.dirty = true;
                        }
                    }
                    for m in self.outbox.entries_after(&run_id, last) {
                        self.send(m);
                    }
                } else {
                    self.abandon(&run_id).await;
                }
            }
            "device.settings" => {
                if let Some(h) = device_settings_for(&v, crate::herdr::ID) {
                    let mut cfg = RunnerConfig::load(&self.d.paths);
                    if cfg.herdr != h {
                        cfg.herdr = h;
                        if let Err(e) = cfg.save(&self.d.paths) {
                            tracing::warn!(error = %e, "runner: saving device settings failed");
                        }
                    }
                    self.cfg.herdr = h;
                    self.d.refresh_herdr_settings();
                }
                // Orca (§17.9): only the import exists so far (PLQ-544); a server that does not
                // name Orca leaves it as it was
                if let Some(o) = device_settings_for(&v, crate::workspace::orca::ID).filter(|_| v.get("integrations").is_some()) {
                    let mut cfg = RunnerConfig::load(&self.d.paths);
                    if cfg.orca != o {
                        cfg.orca = o;
                        if let Err(e) = cfg.save(&self.d.paths) {
                            tracing::warn!(error = %e, "runner: saving device settings failed");
                        }
                    }
                    self.cfg.orca = o;
                    self.d.refresh_orca_settings();
                }
                // Rex (§17.10, PLQ-547): export and import; a server that does not name Rex leaves
                // it as it was
                if let Some(x) = device_settings_for(&v, crate::workspace::rex::ID).filter(|_| v.get("integrations").is_some()) {
                    let mut cfg = RunnerConfig::load(&self.d.paths);
                    if cfg.rex != x {
                        cfg.rex = x;
                        if let Err(e) = cfg.save(&self.d.paths) {
                            tracing::warn!(error = %e, "runner: saving device settings failed");
                        }
                    }
                    self.cfg.rex = x;
                    self.d.refresh_rex_settings();
                }
            }
            "local.read" => {
                let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
                let session_id = v.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
                let lines = v.get("lines").and_then(Value::as_u64).map(|l| l.min(400) as u32);
                if request_id.is_empty() || request_id.len() > 100 {
                    return;
                }
                let (d, tx) = (self.d.clone(), self.ws_tx.clone());
                tokio::spawn(async move {
                    let read = if session_id.starts_with("orca:") {
                        let env = crate::workspace::orca::OrcaEnv::from_process(d.cfg.orca_path.as_deref());
                        crate::workspace::orca::read(&d.orca, env, &session_id, lines).await
                    } else if session_id.starts_with("rex:") {
                        let env = crate::workspace::rex::RexEnv::from_process(d.cfg.rex_path.as_deref());
                        crate::workspace::rex::read(&d.rex, env, &session_id, lines).await
                    } else {
                        d.herdr.read(&crate::herdr::HerdrEnv::from_process(), &session_id, lines).await
                    };
                    let msg = match read {
                        Ok(text) => json!({"t": "local.read.result", "requestId": request_id, "text": crate::util::truncate_chars(&text, 200_000)}),
                        Err(e) => json!({"t": "local.read.result", "requestId": request_id, "error": e}),
                    };
                    if let Some(tx) = tx {
                        let _ = tx.send(Message::Text(msg.to_string().into()));
                    }
                });
            }
            "claude.list" | "claude.read" => self.on_claude_request(t, &v),
            "judge.start" => self.on_judge(&v),
            "provider.login.start" | "provider.login.complete" | "provider.login.cancel" => self.on_provider_login(t, &v),
            "orca.handoff" => self.on_orca_handoff(&v),
            "review.git" => self.on_review_git(&v),
            "local.attach" | "local.input" | "local.resize" | "local.detach" => self.on_live(t, &v),
            "hello" | "pong" => {}
            "error" => tracing::warn!(code = ?v.get("code"), message = ?v.get("message"), "runner: server error"),
            _ => {}
        }
    }

    /// `local.attach` / `local.input` / `local.resize` / `local.detach` (§17.8, §17.9): a person's
    /// live view of (and typing into) a herdr session or an Orca terminal (`orca:` ids, PLQ-545),
    /// relayed by the owner's server.
    fn on_live(&self, t: &str, v: &Value) {
        use crate::herdr_live::{LiveEvent, LiveMode};
        let attach_id = v.get("attachId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.local_live || attach_id.is_empty() || attach_id.len() > 100 {
            return;
        }
        let local = self.live.lock().unwrap_or_else(|e| e.into_inner()).get(&attach_id).cloned();
        let hub = self.d.herdr_live.clone();
        match t {
            "local.attach" => {
                if local.is_some() {
                    return;
                }
                let session_id = v.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
                let orca = session_id.starts_with("orca:");
                if orca && !self.local_orca_live {
                    return;
                }
                let mode = match v.get("mode").and_then(Value::as_str) {
                    Some("control") => LiveMode::Control,
                    _ => LiveMode::Observe,
                };
                let size = |k: &str, d: u16| v.get(k).and_then(Value::as_u64).and_then(|n| u16::try_from(n).ok()).unwrap_or(d);
                let req = crate::herdr_live::LiveRequest {
                    mode,
                    cols: size("cols", 120),
                    rows: size("rows", 32),
                    keep_size: v.get("keepSize").and_then(Value::as_bool).unwrap_or(false),
                };
                let (d, tx, map, rex) = (self.d.clone(), self.ws_tx.clone(), self.live.clone(), self.local_rex);
                tokio::spawn(async move {
                    let send = |m: Value| {
                        if let Some(tx) = &tx {
                            let _ = tx.send(Message::Text(m.to_string().into()));
                        }
                    };
                    let opened = if session_id.starts_with("rex:") {
                        // Rex (§17.10): a polled screen and `rex send`, only to servers that know Rex
                        if !rex {
                            return send(
                                json!({"t": "local.attach.result", "attachId": attach_id, "error": "This server does not relay Rex sessions", "reason": "invalid_params"}),
                            );
                        }
                        let env = crate::workspace::rex::RexEnv::from_process(d.cfg.rex_path.as_deref());
                        crate::workspace::rex::attach_live(&d.rex, &d.herdr_live, &env, &session_id, req, LIVE_OWNER).await
                    } else if orca {
                        let env = crate::workspace::orca::OrcaEnv::from_process(d.cfg.orca_path.as_deref());
                        crate::workspace::orca_live::attach(&d.herdr_live, &d.orca, &env, &session_id, req.mode, LIVE_OWNER).await
                    } else {
                        let env = crate::herdr::HerdrEnv::from_process();
                        d.herdr_live.attach(&d.herdr, &env, &session_id, req, LIVE_OWNER).await
                    };
                    let (info, mut rx) = match opened {
                        Ok(x) => x,
                        Err(e) => return send(json!({"t": "local.attach.result", "attachId": attach_id, "error": e.message, "reason": e.reason})),
                    };
                    map.lock().unwrap_or_else(|e| e.into_inner()).insert(attach_id.clone(), info.attachment_id.clone());
                    send(
                        json!({"t": "local.attach.result", "attachId": attach_id, "flavor": info.flavor, "cols": info.cols, "rows": info.rows, "resizable": info.resizable}),
                    );
                    let resized = |cols: u16, rows: u16| json!({"t": "local.resized", "attachId": attach_id, "cols": cols, "rows": rows});
                    let mut seq: u64 = 0;
                    let reason = loop {
                        let Some(ev) = rx.recv().await else { break None };
                        match ev {
                            LiveEvent::Output(mut data) => {
                                // coalesce what is already there (one message ≤ 64 KiB)
                                let mut end = None;
                                while data.len() < 64 * 1024 {
                                    match rx.try_recv() {
                                        Ok(LiveEvent::Output(more)) => data.extend(more),
                                        Ok(LiveEvent::Resized { cols, rows }) => send(resized(cols, rows)),
                                        Ok(LiveEvent::Ended(r)) => {
                                            end = Some(r);
                                            break;
                                        }
                                        Err(_) => break,
                                    }
                                }
                                seq += 1;
                                send(
                                    json!({"t": "local.output", "attachId": attach_id, "seq": seq, "dataBase64": base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &data)}),
                                );
                                if end.is_some() {
                                    break end;
                                }
                            }
                            LiveEvent::Resized { cols, rows } => send(resized(cols, rows)),
                            LiveEvent::Ended(r) => break Some(r),
                        }
                    };
                    map.lock().unwrap_or_else(|e| e.into_inner()).remove(&attach_id);
                    if let Some(r) = reason {
                        send(json!({"t": "local.detached", "attachId": attach_id, "reason": r}));
                    }
                });
            }
            "local.input" => {
                let gone = json!({"t": "local.detached", "attachId": attach_id, "reason": "removed"});
                let Some(local) = local else { return self.send(gone) };
                let data = v.get("data").and_then(Value::as_str).unwrap_or("");
                if let Err(e) = hub.input(LIVE_OWNER, &local, data.as_bytes().to_vec()) {
                    if e.reason == crate::error::ErrorReason::AttachmentNotFound {
                        return self.send(gone);
                    }
                    self.send(json!({"t": "local.input.rejected", "attachId": attach_id, "error": e.message, "reason": e.reason}));
                }
            }
            "local.resize" => {
                let Some(local) = local else { return };
                let size = |k: &str| v.get(k).and_then(Value::as_u64).and_then(|n| u16::try_from(n).ok());
                if let (Some(c), Some(r)) = (size("cols"), size("rows")) {
                    let _ = hub.resize(LIVE_OWNER, &local, c, r);
                }
            }
            _ => {
                if let Some(local) = local {
                    self.live.lock().unwrap_or_else(|e| e.into_inner()).remove(&attach_id);
                    let _ = hub.detach(LIVE_OWNER, &local);
                }
            }
        }
    }

    /// `orca.handoff` (§17.9, PLQ-546, D54): a person hands a task over to Orca (`options`,
    /// `create`) or the server looks for the handed-off agent's result (`status`). Answered off the
    /// event loop with `orca.handoff.result`.
    fn on_orca_handoff(&self, v: &Value) {
        use crate::workspace::orca_handoff;
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.orca_handoff || request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let op = v.get("op").and_then(Value::as_str).unwrap_or("").to_string();
        let (d, tx, v) = (self.d.clone(), self.ws_tx.clone(), v.clone());
        tokio::spawn(async move {
            let env = crate::workspace::orca::OrcaEnv::from_process(d.cfg.orca_path.as_deref());
            let answer = match env.locate() {
                None => Err(crate::workspace::orca::not_found_message()),
                Some(program) => match op.as_str() {
                    "options" => orca_handoff::options(&program).await,
                    "create" => match orca_handoff::CreateRequest::from_json(&v) {
                        Ok(req) => orca_handoff::create(&program, &req).await,
                        Err(e) => Err(e),
                    },
                    "status" => {
                        let worktree = v.get("worktreeId").and_then(Value::as_str).unwrap_or("");
                        orca_handoff::status(&program, worktree, v.get("paneKey").and_then(Value::as_str)).await
                    }
                    _ => Err("Unknown Orca handoff request".to_string()),
                },
            };
            let msg = match answer {
                Ok(result) => json!({"t": "orca.handoff.result", "requestId": request_id, "result": result}),
                Err(e) => json!({"t": "orca.handoff.result", "requestId": request_id, "error": crate::util::truncate_chars(&e, 2000)}),
            };
            if let Some(tx) = tx {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    /// `judge.start` (§10.7, PLQ-571): one tool-less model turn on this device's login, answered
    /// off the event loop with `judge.result` (the answer or an error with a `code`).
    fn on_judge(&self, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let params = serde_json::from_value::<crate::judge::JudgeParams>(v.clone());
        let (d, tx) = (self.d.clone(), self.ws_tx.clone());
        tokio::spawn(async move {
            let out = match params {
                Ok(p) => crate::judge::run(&d, p).await,
                Err(e) => Err(RpcError::invalid_params(format!("Invalid judge job: {e}"))),
            };
            let msg = match out {
                Ok(r) => {
                    json!({"t": "judge.result", "requestId": request_id, "text": r.text, "model": r.model, "truncated": r.truncated, "durationMs": r.duration_ms})
                }
                Err(e) => json!({"t": "judge.result", "requestId": request_id, "code": judge_code(&e), "error": crate::util::truncate_chars(&e.message, 2000)}),
            };
            if let Some(tx) = tx {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    /// `provider.login.start` / `complete` / `cancel` (§10.10, PLQ-589): the owner signs this
    /// device in to a provider from Hive5. Only the sign-in URL goes out (`provider.login.url`) and
    /// only the claude.ai code comes in; the credentials stay on the device. The outcome is one
    /// `provider.login.done`, then (on success) the provider report of §10.9.
    fn on_provider_login(&self, t: &str, v: &Value) {
        use crate::provider_login::{done_error, valid_login_id, Code, LoginError};
        let login_id = v.get("loginId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.provider_login || !valid_login_id(&login_id) {
            return;
        }
        let Some(tx) = self.ws_tx.clone() else { return };
        let send = |tx: &mpsc::UnboundedSender<Message>, msg: Value| {
            let _ = tx.send(Message::Text(msg.to_string().into()));
        };
        match t {
            "provider.login.start" => {
                let provider = v.get("provider").and_then(Value::as_str).unwrap_or("claude").to_string();
                let (d, logins, report) = (self.d.clone(), self.logins.clone(), self.provider_status);
                tokio::spawn(async move {
                    let (d2, tx2, id2) = (d.clone(), tx.clone(), login_id.clone());
                    let on_done = move |outcome: crate::provider_login::Outcome| {
                        let msg = match &outcome {
                            Ok(()) => json!({"t": "provider.login.done", "loginId": id2, "ok": true}),
                            Err(e) => done_error(&id2, e),
                        };
                        let _ = tx2.send(Message::Text(msg.to_string().into()));
                        if outcome.is_ok() && report {
                            // the server sees the new login at once (§10.9)
                            tokio::spawn(async move {
                                if let Some(msg) = crate::provider_status::report(&d2).await {
                                    let _ = tx2.send(Message::Text(msg.to_string().into()));
                                }
                            });
                        }
                    };
                    match logins.start(&d, &login_id, &provider, on_done).await {
                        Ok(s) => send(&tx, json!({"t": "provider.login.url", "loginId": login_id, "url": s.url, "expiresAt": s.expires_at})),
                        Err(e) => send(&tx, done_error(&login_id, &e)),
                    }
                });
            }
            "provider.login.complete" => {
                let code = v.get("code").and_then(Value::as_str).unwrap_or("");
                if let Err(e) = self.logins.complete(&login_id, code) {
                    // a code that never reached the CLI ends the login: the owner starts again
                    if e.code != Code::NotWaiting {
                        self.logins.cancel(&login_id);
                    }
                    send(&tx, done_error(&login_id, &e));
                }
            }
            _ => {
                if !self.logins.cancel(&login_id) {
                    send(&tx, done_error(&login_id, &LoginError { code: Code::NotWaiting, message: "No login with this id is running".into() }));
                }
            }
        }
    }

    /// `review.git` (§10.8, PLQ-572): a git operation of a result review in one of this device's
    /// mapped repositories (never another directory), answered off the event loop with
    /// `review.git.result`.
    fn on_review_git(&self, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.result_snapshots || request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let cwd = v.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
        let cfg = RunnerConfig::load(&self.d.paths);
        let mapped: Vec<String> = cfg.projects.values().chain(cfg.repos.values()).cloned().collect();
        let (tx, v) = (self.ws_tx.clone(), v.clone());
        tokio::spawn(async move {
            let answer = match review_cwd(&cwd, &mapped) {
                None => Err("The directory is not a repository mapped on this device".to_string()),
                Some(dir) => match serde_json::from_value::<crate::review_git::ReviewOp>(v) {
                    Ok(op) => crate::review_git::execute(&dir, op).await,
                    Err(e) => Err(format!("Invalid review request: {}", crate::util::truncate_chars(&e.to_string(), 200))),
                },
            };
            let msg = match answer {
                Ok(result) => json!({"t": "review.git.result", "requestId": request_id, "result": result}),
                Err(e) => json!({"t": "review.git.result", "requestId": request_id, "error": crate::util::truncate_chars(&e, 2000)}),
            };
            if let Some(tx) = tx {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    /// `claude.list` / `claude.read` (§18): read-only, answered off the event loop.
    fn on_claude_request(&self, t: &str, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.claude_sessions || request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let root = crate::claude_history::projects_dir(&self.d.daemon_env);
        let list = t == "claude.list";
        let limit = v
            .get("limit")
            .and_then(Value::as_u64)
            .map_or(crate::claude_history::MAX_LISTED, |l| usize::try_from(l).unwrap_or(usize::MAX).clamp(1, crate::claude_history::MAX_LISTED));
        let session_id = v.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
        let tx = self.ws_tx.clone();
        tokio::spawn(async move {
            let answer = tokio::task::spawn_blocking(move || {
                let Some(root) = root else {
                    return Err("The Claude Code directory (~/.claude) was not found on the device".to_string());
                };
                if list {
                    Ok(json!({"sessions": crate::claude_history::list(&root, limit)}))
                } else {
                    crate::claude_history::read(&root, &session_id).map(|t| json!({"transcript": t}))
                }
            })
            .await
            .unwrap_or_else(|e| Err(format!("Reading Claude Code conversations failed: {e}")));
            let mut msg = match answer {
                Ok(v) => v,
                Err(e) => json!({"error": e}),
            };
            msg["t"] = json!(if list { "claude.list.result" } else { "claude.read.result" });
            msg["requestId"] = json!(request_id);
            if let Some(tx) = tx {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    async fn abandon(&mut self, run_id: &str) {
        if let Some(r) = self.runs.runs.remove(run_id) {
            if let Some(sid) = r.session_id {
                let alive = self.d.get(&sid).map(|s| s.lock().info.lifecycle != Lifecycle::Exited).unwrap_or(false);
                // PLQ-595: an abandoned run of a private conversation leaves no session behind
                if alive || r.private {
                    let _ = self.d.kill(&sid, None, r.private).await;
                }
            }
        }
        self.pending_text.remove(run_id);
        self.outbox.remove(run_id);
        self.dirty = true;
        self.update_active();
    }

    fn reject(&self, run_id: &str, code: &str, message: String) {
        self.send(json!({"t": "run.rejected", "runId": run_id, "code": code, "message": message}));
    }

    fn start_job(&mut self, job: Job) {
        let run_id = job.run_id.clone();
        if let Some(existing) = self.runs.runs.get(&run_id) {
            if existing.finished {
                self.reject(&run_id, "duplicate", "This run has already been executed on the device".into());
            } else if !self.starting.contains_key(&run_id) {
                self.send(json!({"t": "run.accepted", "runId": run_id}));
            } // else: `run.accepted` follows once its session has started
            return;
        }
        if let Some(key) = job.idempotency_key.as_deref().filter(|k| !k.is_empty()) {
            if self.runs.runs.values().any(|r| r.idempotency_key.as_deref() == Some(key)) {
                self.reject(&run_id, "duplicate", "A job with this key has already been accepted".into());
                return;
            }
        }
        if job.provider.as_deref().is_some_and(|p| p != "claude" && p != crate::agent::PROVIDER_CODEX) {
            self.reject(&run_id, "unsupported", format!("Provider {} is not supported by Hive5 Core", job.provider.as_deref().unwrap_or("")));
            return;
        }
        let active = self.runs.runs.values().filter(|r| !r.finished).count() as u32;
        if active >= self.cfg.max_runs() {
            self.reject(&run_id, "busy", "The device is already running the maximum number of runs".into());
            return;
        }
        let project_id = job.project.as_ref().map(|p| p.id.clone()).or(job.project_id.clone());
        let mut project_path: Option<String> = None;
        let from_claude = job.cwd_source.as_deref() == Some("claude_session");
        // PLQ-595 (D11): a run of a private conversation; its own scratch folder, when it gets one
        let private = self.private_retention && job.private_conversation.is_some() && !from_claude;
        let mut private_scratch: Option<String> = None;
        let claude_cwd = if from_claude {
            let resume = job.resume_session_id.clone().unwrap_or_default();
            let found = crate::claude_history::projects_dir(&self.d.daemon_env)
                .ok_or_else(|| "The Claude Code directory (~/.claude) was not found on the device".to_string())
                .and_then(|root| crate::claude_history::session_cwd(&root, &resume));
            match found {
                Ok(dir) => Some(dir),
                Err(e) => {
                    self.reject(&run_id, "invalid_job", e);
                    return;
                }
            }
        } else {
            None
        };
        let mapped = if claude_cwd.is_some() {
            None
        } else {
            match mapped_path(&self.cfg.projects, &self.cfg.repos, project_id.as_deref(), job.repo.as_ref(), origin_url) {
                Ok(path) => path,
                Err(message) => {
                    self.reject(&run_id, "no_project_mapping", message);
                    return;
                }
            }
        };
        let cwd = if let Some(dir) = claude_cwd {
            // the conversation lives in its folder: `--resume` finds it only there (never a worktree)
            let path = dir.to_string_lossy().into_owned();
            if self.runs.runs.values().any(|r| !r.finished && r.project_path.as_deref() == Some(path.as_str())) {
                self.reject(
                    &run_id,
                    "busy",
                    "Another run is already in progress in the folder of this Claude Code conversation: try again after it ends".into(),
                );
                return;
            }
            project_path = Some(path);
            dir
        } else {
            match mapped.as_ref() {
                Some(path) => {
                    project_path = Some(path.clone());
                    let p = PathBuf::from(path);
                    if !p.is_dir() {
                        self.reject(
                            &run_id,
                            "no_project_mapping",
                            if job.repo.is_some() {
                                format!("The local repository path does not exist: {path}. Fix it in the Hive5 app (Device → Projects)")
                            } else {
                                format!("The local project path does not exist: {path}. Fix it in the Hive5 app (Device → Projects)")
                            },
                        );
                        return;
                    }
                    p
                }
                None if job.workspace.as_deref() == Some("none") || project_id.is_none() => {
                    let shared_dir = self.d.paths.scratch().join(sanitize_name(&job.agent_id));
                    // PLQ-595: a private conversation works in its own folder (never the agent's
                    // folder other conversations use), unless its provider session began there
                    let dir = match job.private_conversation.as_ref().filter(|_| private) {
                        Some(pc) if !self.resumes_in(&job, &shared_dir) => {
                            let own = self.d.paths.scratch().join("private").join(sanitize_name(&pc.channel_id)).join(sanitize_name(&job.agent_id));
                            private_scratch = Some(own.to_string_lossy().into_owned());
                            own
                        }
                        _ => shared_dir,
                    };
                    if let Err(e) = std::fs::create_dir_all(&dir) {
                        self.reject(&run_id, "internal", format!("Cannot create the working directory: {e}"));
                        return;
                    }
                    dir
                }
                None => {
                    let name = job.project.as_ref().and_then(|p| p.name.clone()).unwrap_or_else(|| project_id.clone().unwrap_or_default());
                    self.reject(&run_id, "no_project_mapping", format!("No local path for project {name}: set it in the Hive5 app (Device → Projects)"));
                    return;
                }
            }
        };
        // PLQ-617: a same-session continuation of a parallel run works on in the worktree that run
        // kept for its resume window (the provider finds its session only in that folder)
        let resumed = if from_claude { None } else { self.take_kept(job.continues_run_id.as_deref(), project_path.as_deref()) };
        // two runs must never edit the same working copy at once: a run that shares its project
        // with an active run works in its own git worktree (or waits when the dir is no repo)
        let shared = !from_claude
            && resumed.is_none()
            && project_path.as_ref().is_some_and(|pp| self.runs.runs.values().any(|r| !r.finished && r.project_path.as_deref() == Some(pp.as_str())));
        let worktree = if let Some(wt) = resumed.clone() {
            Some(wt)
        } else if shared {
            if !cwd.join(".git").exists() {
                self.reject(
                    &run_id,
                    "busy",
                    "Another run is already in progress on this project and the directory is not a git repository: try again after it ends".into(),
                );
                return;
            }
            Some(self.d.paths.worktrees().join(sanitize_name(&run_id)))
        } else {
            None
        };
        self.runs.runs.insert(
            run_id.clone(),
            RunState {
                run_id: run_id.clone(),
                idempotency_key: job.idempotency_key.clone(),
                recovery: job.recovery_prompt.as_deref().is_some_and(|p| !p.trim().is_empty()),
                project_path: project_path.clone(),
                worktree: worktree.as_ref().map(|w| w.to_string_lossy().into_owned()),
                keep_ms: job.resume_window_ms.filter(|ms| self.resume_window && *ms > 0).map(|ms| ms.min(MAX_RESUME_WINDOW_MS)),
                private,
                scratch: private_scratch,
                ..Default::default()
            },
        );
        self.starting.insert(run_id.clone(), Vec::new());
        self.dirty = true;
        self.update_active();
        // PLQ-572 (D28, D60 i1): a run in a mapped repository itself (not a parallel run's
        // temporary worktree, not an imported conversation's folder) gets a start snapshot
        let snapshot = self.result_snapshots && !from_claude && worktree.is_none() && mapped.is_some() && job.workspace.as_deref() != Some("none");
        let d = self.d.clone();
        let tx = self.start_tx.clone();
        let server = self.conn.server.clone();
        let token = self.conn.token.clone();
        tokio::spawn(async move {
            let cwd = match &worktree {
                Some(wt) if resumed.is_some() => wt.clone(),
                Some(wt) => match add_worktree(&cwd, wt).await {
                    Ok(()) => wt.clone(),
                    Err(e) => {
                        let _ = tx.send(StartDone {
                            run_id: job.run_id.clone(),
                            result: Err(("internal", format!("Cannot create a git worktree for a parallel run: {e}"))),
                            snapshot: None,
                        });
                        return;
                    }
                },
                None => cwd,
            };
            let snap = if snapshot && crate::review_git::is_repository(&cwd) {
                match crate::review_git::start_snapshot(&cwd, &job.run_id).await {
                    Ok(s) => Some((cwd.to_string_lossy().into_owned(), s)),
                    Err(e) => {
                        tracing::warn!(error = %e, run = %job.run_id, "runner: worktree snapshot before the run failed");
                        None
                    }
                }
            } else {
                None
            };
            let result = start_session_for_job(&d, &job, cwd, &server, &token).await;
            let _ = tx.send(StartDone { run_id: job.run_id.clone(), result, snapshot: snap });
        });
    }

    /// Remove what a finished run left on disk: downloaded attachments and its git worktree (whose
    /// state is kept on a hidden ref first, PLQ-611). With a resume window (`keep`, PLQ-617) the
    /// worktree stays until the window ends, `run.release` comes or a continuation takes it over.
    /// PLQ-595 (D11): a run of a private conversation is kept for its window even without a
    /// worktree; when the window ends (or at once, without one) its hive5-core session (state,
    /// transcript, logs) and its private scratch folder go too.
    fn cleanup_run(&mut self, run_id: &str, kill_session: Option<String>, keep: bool) {
        let d = self.d.clone();
        let downloads = d.paths.downloads().join(sanitize_name(run_id));
        let state = self.runs.runs.get(run_id).cloned().unwrap_or_default();
        let mut worktree = state.worktree.clone().zip(state.project_path.clone());
        let keep_ms = state.keep_ms.filter(|_| keep);
        let session = kill_session.clone().or_else(|| state.session_id.clone());
        let mut remove_session = false;
        let mut scratch = None;
        if let Some(ms) = keep_ms.filter(|_| state.private || worktree.is_some()) {
            tracing::info!(run = %run_id, private = state.private, "runner: the run's folder stays for its resume window");
            let (repo, wt) = worktree.take().map(|(wt, repo)| (repo, wt)).unwrap_or_default();
            self.runs.kept.insert(
                run_id.to_string(),
                KeptRun {
                    project_path: repo,
                    worktree: wt,
                    until_ms: now_ms().saturating_add(ms),
                    private: state.private,
                    session_id: session.clone().filter(|_| state.private),
                    scratch: state.scratch.clone().filter(|_| state.private),
                },
            );
            self.dirty = true;
        } else if state.private {
            // no window (none asked, or the start failed): the content goes now
            remove_session = true;
            scratch = self.scratch_to_remove(run_id, state.scratch.as_deref());
        }
        let run_id = run_id.to_string();
        let kill = if remove_session { session } else { kill_session };
        tokio::spawn(async move {
            if let Some(sid) = kill {
                let _ = d.kill(&sid, None, remove_session).await;
            }
            let _ = tokio::fs::remove_dir_all(&downloads).await;
            if let Some((wt, repo)) = worktree {
                finish_worktree(std::path::Path::new(&repo), std::path::Path::new(&wt), &run_id).await;
            }
            if let Some(dir) = scratch {
                let _ = tokio::fs::remove_dir_all(&dir).await;
            }
        });
    }

    /// PLQ-595: the private scratch folder `run_id` worked in, moved out of the way now (so a run
    /// that starts next in the same conversation gets a fresh folder) when no active run and no
    /// other kept run of the conversation uses it; the moved folder is then removed in the background.
    fn scratch_to_remove(&self, run_id: &str, scratch: Option<&str>) -> Option<PathBuf> {
        let dir = scratch?;
        let in_use = self.runs.runs.values().any(|r| r.run_id != run_id && !r.finished && r.scratch.as_deref() == Some(dir))
            || self.runs.kept.iter().any(|(id, k)| id != run_id && k.scratch.as_deref() == Some(dir));
        if in_use || !std::path::Path::new(dir).exists() {
            return None;
        }
        let trash = self.d.paths.runner_dir().join("trash");
        let _ = std::fs::create_dir_all(&trash);
        let target = trash.join(format!("{}-{}", sanitize_name(run_id), uuid::Uuid::new_v4()));
        match std::fs::rename(dir, &target) {
            Ok(()) => Some(target),
            Err(e) => {
                tracing::warn!(run = %run_id, error = %e, "runner: cannot move the private scratch folder away; removing it in place");
                let _ = std::fs::remove_dir_all(dir);
                None
            }
        }
    }

    /// PLQ-617: the worktree `run_id` kept for its resume window, taken over by a continuation in
    /// the same repository (it is no longer kept: the continuation's own end decides about it).
    /// PLQ-595: a private run's session goes now (the continuation has its own); its scratch
    /// folder is the continuation's too.
    fn take_kept(&mut self, run_id: Option<&str>, project_path: Option<&str>) -> Option<PathBuf> {
        let id = run_id?;
        let k = self.runs.kept.get(id)?;
        if !k.has_worktree() || Some(k.project_path.as_str()) != project_path || !std::path::Path::new(&k.worktree).is_dir() {
            return None;
        }
        let k = self.runs.kept.remove(id)?;
        self.dirty = true;
        tracing::info!(run = %id, worktree = %k.worktree, "runner: a continuation resumes in the kept worktree");
        if let Some(sid) = k.session_id.clone() {
            let d = self.d.clone();
            tokio::spawn(async move {
                let _ = d.kill(&sid, None, true).await;
            });
        }
        Some(PathBuf::from(k.worktree))
    }

    /// PLQ-617: `run.release` ("End"): the run's resume window ends now.
    fn release_kept(&mut self, run_id: &str) {
        if let Some(k) = self.runs.kept.remove(run_id) {
            self.dirty = true;
            let scratch = if k.private { self.scratch_to_remove(run_id, k.scratch.as_deref()) } else { None };
            spawn_finish_kept(self.d.clone(), run_id.to_string(), k, scratch);
        }
    }

    /// PLQ-617: kept worktrees whose resume window ended are saved on their ref and removed.
    fn sweep_kept(&mut self) {
        let now = now_ms();
        let due: Vec<String> = self.runs.kept.iter().filter(|(_, k)| k.until_ms <= now).map(|(id, _)| id.clone()).collect();
        for id in due {
            self.release_kept(&id);
        }
    }

    /// PLQ-595: a private conversation that began before it had its own scratch folder: its
    /// provider session (Claude) lives in `dir`, the agent's shared folder, and `--resume` finds it
    /// only there. Without a readable session file (another provider, run-as homes) it is not.
    fn resumes_in(&self, job: &Job, dir: &std::path::Path) -> bool {
        let Some(id) = job.resume_session_id.as_deref().filter(|id| crate::claude_history::valid_session_id(id)) else {
            return false;
        };
        let Some(root) = crate::claude_history::projects_dir(&self.d.daemon_env) else { return false };
        let Ok(cwd) = crate::claude_history::session_cwd(&root, id) else { return false };
        let canon = |p: &std::path::Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        canon(&cwd) == canon(dir)
    }

    /// The session of a job started (or not): `run.accepted` goes out before any message of the
    /// run (§10.3), then the session events that arrived in the meantime, in their order.
    async fn on_start_done(&mut self, done: StartDone) {
        let held = self.starting.remove(&done.run_id).unwrap_or_default();
        match done.result {
            Ok((sid, sandbox)) => {
                if let Some(r) = self.runs.runs.get_mut(&done.run_id) {
                    r.session_id = Some(sid);
                }
                self.dirty = true;
                // PLQ-554: the sandbox the session actually got (the run page shows it)
                self.send(json!({"t": "run.accepted", "runId": done.run_id, "sandbox": sandbox}));
                // PLQ-572: where the result review of the run starts (the server keeps the review)
                if let Some((cwd, s)) = &done.snapshot {
                    self.send(json!({"t": "run.snapshot", "runId": done.run_id, "cwd": cwd, "commit": s.commit, "head": s.head, "branch": s.branch}));
                }
                for ev in &held {
                    self.on_event(ev).await;
                }
            }
            Err((code, message)) => {
                self.cleanup_run(&done.run_id, None, false);
                self.runs.runs.remove(&done.run_id);
                self.outbox.remove(&done.run_id);
                self.dirty = true;
                self.update_active();
                self.reject(&done.run_id, code, message);
            }
        }
    }
}

/// The session's idempotency key: the job's execution key. A run continued after a pause (95 %
/// limit, flow budget, restart) is a new execution of the same run id; keyed by the run id it would
/// get the first execution's session back (killed when that turn ended) and never start.
fn session_idempotency_key(job: &Job) -> String {
    job.idempotency_key.clone().filter(|k| !k.is_empty()).unwrap_or_else(|| job.run_id.clone())
}

fn close_outcome(code: u16, reason: &str) -> Outcome {
    match code {
        4401 => Outcome::Stop("unauthorized", Some("The server rejected the device token".into())),
        4403 => Outcome::Stop("revoked", Some("The device was disconnected from Hive5".into())),
        4409 => Outcome::Stop("offline", Some("Another instance uses this device token".into())),
        c if c == u16::from(CloseCode::Away) => Outcome::Reconnect(Some("The server is restarting".into())),
        _ => Outcome::Reconnect(if reason.is_empty() { None } else { Some(reason.to_string()) }),
    }
}

async fn sleep_opt(at: Option<Instant>) {
    match at {
        Some(t) => tokio::time::sleep_until(t).await,
        None => std::future::pending::<()>().await,
    }
}

async fn start_session_for_job(d: &Arc<Daemon>, job: &Job, cwd: PathBuf, server: &str, token: &str) -> Result<(String, String), (&'static str, String)> {
    let mut attachments = Vec::new();
    if let Some(list) = job.attachments.as_ref().filter(|l| !l.is_empty()) {
        let dir = d.paths.downloads().join(sanitize_name(&job.run_id));
        crate::store::ensure_private_dir(&dir).map_err(|e| ("internal", e.to_string()))?;
        let client = download_client().map_err(|e| ("internal", e.to_string()))?;
        for a in list {
            let path = download(&client, server, token, a, &dir).await.map_err(|e| ("invalid_job", format!("Cannot download attachment {}: {e}", a.name)))?;
            attachments.push(AttachmentInput {
                name: a.name.clone(),
                mime_type: a.mime_type.clone(),
                path: Some(path.to_string_lossy().into_owned()),
                data_base64: None,
            });
        }
    }
    let mut labels = Labels::new();
    labels.insert("hive.runId".into(), job.run_id.clone());
    labels.insert("hive.agentId".into(), job.agent_id.clone());
    labels.insert("hive.orgId".into(), job.org_id.clone());
    labels.insert("hive.userId".into(), job.acting_user_id.clone());
    labels.insert("hive.source".into(), "runner".into());
    let mut mcp = BTreeMap::new();
    if let Some(m) = &job.mcp {
        mcp.insert("hive".to_string(), json!({"type": "http", "url": m.url, "headers": {"Authorization": format!("Bearer {}", m.token)}}));
    }
    // PLQ-554 (D53): the sandbox is on by default; the device's extra paths and the notices
    let roots = d.workspace_roots();
    let home = d.daemon_env.get("HOME").filter(|h| !h.is_empty()).map(PathBuf::from);
    let (isolation, notices) = crate::runner::sandbox::plan(
        job.sandbox.as_ref(),
        &crate::runner::sandbox::Env {
            configured: d.cfg.isolation.sandbox,
            caps: &d.caps,
            home: home.as_deref(),
            roots: &roots,
            state: &d.paths.state,
            codex: job.provider.as_deref() == Some(crate::agent::PROVIDER_CODEX),
        },
    );
    let spec = AgentSessionSpec {
        // Codex runs use the device user's own Codex login (~/.codex)
        provider: job.provider.clone().filter(|p| p == crate::agent::PROVIDER_CODEX),
        prompt: Some(job.prompt.clone()),
        attachments: Some(attachments),
        system_prompt: job.system_prompt.clone().filter(|s| !s.is_empty()),
        system_prompt_mode: job.system_prompt_mode,
        model: job.model.clone().filter(|m| !m.is_empty()),
        permission_mode: job.permission_mode,
        mcp_servers: if mcp.is_empty() { None } else { Some(mcp) },
        resume: job.resume_session_id.clone().filter(|r| !r.is_empty()),
        max_turns: job.max_turns,
        recovery_prompt: job.recovery_prompt.clone().filter(|p| !p.trim().is_empty()),
        guards: job.guards.clone(),
        ..Default::default()
    };
    let params = SessionStartParams {
        kind: "agent".into(),
        name: None,
        labels: Some(labels),
        cwd: cwd.to_string_lossy().into_owned(),
        env: None,
        // the sandbox (PLQ-554) and the job's egress allowlist (PLQ-555)
        isolation: Some(IsolationOptions { network: job_isolation(job).and_then(|o| o.network), ..isolation }),
        idempotency_key: Some(session_idempotency_key(job)),
        agent: Some(spec),
        terminal: None,
    };
    match d.start_session_with(params, notices).await {
        Ok((s, _)) => Ok((s.id, s.isolation.sandbox)),
        Err(e) => Err(("internal", rpc_message(&e))),
    }
}

/// The isolation a job asks for: only its network policy (PLQ-555); everything else stays the
/// daemon's default, as for jobs without one.
fn job_isolation(job: &Job) -> Option<crate::types::IsolationOptions> {
    job.network.clone().map(|n| crate::types::IsolationOptions { network: Some(crate::types::NetworkOption::Policy(n)), ..Default::default() })
}

/// `judge.result.code` of a failed judge job (`packages/contracts/src/runners.ts`)
fn judge_code(e: &RpcError) -> &'static str {
    match e.reason {
        ErrorReason::InvalidProvider => "unsupported",
        ErrorReason::InvalidParams => "invalid",
        ErrorReason::MaxSessions => "busy",
        ErrorReason::Timeout => "timeout",
        ErrorReason::ClaudeNotFound | ErrorReason::IsolationRequired => "unavailable",
        _ => "failed",
    }
}

fn rpc_message(e: &RpcError) -> String {
    e.message.clone()
}

/// HTTP client for attachment downloads: no redirects (a signed link never needs one, and a
/// redirect must not carry the request elsewhere).
fn download_client() -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent(format!("hive5-core/{}", crate::types::VERSION))
        .timeout(std::time::Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}

/// Resolve an attachment URL against the configured server: relative paths, or absolute URLs
/// with exactly the server's scheme, host and port. Returns (url, needs the device token).
pub(crate) fn attachment_url(server: &str, raw: &str) -> anyhow::Result<(reqwest::Url, bool)> {
    let base = reqwest::Url::parse(server).map_err(|e| anyhow::anyhow!("invalid server address: {e}"))?;
    let url = if raw.starts_with('/') && !raw.starts_with("//") {
        base.join(raw)?
    } else {
        let u = reqwest::Url::parse(raw).map_err(|_| anyhow::anyhow!("invalid attachment address"))?;
        if u.scheme() != base.scheme() || u.host_str() != base.host_str() || u.port_or_known_default() != base.port_or_known_default() {
            anyhow::bail!("address outside the Hive5 server");
        }
        u
    };
    if url.scheme() != base.scheme() || url.host_str() != base.host_str() || url.port_or_known_default() != base.port_or_known_default() {
        anyhow::bail!("address outside the Hive5 server");
    }
    // signed attachment links authorize themselves; the long-lived device token is not sent
    let signed = url.path().starts_with("/api/chat/attachments/") && url.query_pairs().any(|(k, _)| k == "sig");
    Ok((url, !signed))
}

async fn download(client: &reqwest::Client, server: &str, token: &str, a: &JobAttachment, dir: &std::path::Path) -> anyhow::Result<PathBuf> {
    let (url, with_token) = attachment_url(server, &a.url)?;
    let req = client.get(url);
    let req = if with_token { req.bearer_auth(token) } else { req };
    let mut resp = req.send().await?.error_for_status()?;
    if resp.status().is_redirection() {
        anyhow::bail!("the server redirected the attachment download");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_DOWNLOAD {
            anyhow::bail!("the file is too large (max. 25 MiB)");
        }
    }
    if let Some(want) = a.sha256.as_deref().filter(|s| !s.is_empty()) {
        let got = hex(&Sha256::digest(&bytes));
        if !got.eq_ignore_ascii_case(want) {
            anyhow::bail!("the checksum does not match");
        }
    }
    let mut path = dir.join(sanitize_name(&a.name));
    let mut n = 1;
    while path.exists() {
        n += 1;
        path = dir.join(format!("{n}-{}", sanitize_name(&a.name)));
    }
    crate::store::write_private(&path, &bytes)?;
    Ok(path)
}

/// The directory a `review.git` request names, when it is one of the mapped repositories
/// (`projects` / `repos` of runner.json, compared canonical); anything else is refused.
fn review_cwd(cwd: &str, mapped: &[String]) -> Option<PathBuf> {
    let want = crate::review_git::canonical(cwd)?;
    mapped.iter().filter_map(|m| crate::review_git::canonical(m)).find(|m| *m == want)
}

/// unix time in milliseconds (the end of a resume window survives a daemon restart)
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// PLQ-617: the end of a kept worktree's window: its state on `refs/hive/runs/<runId>`, then removed.
fn spawn_finish_kept(d: Arc<Daemon>, run_id: String, k: KeptRun, scratch: Option<PathBuf>) {
    tokio::spawn(async move {
        if k.has_worktree() {
            tracing::info!(run = %run_id, "runner: the resume window ended; the worktree is saved and removed");
            finish_worktree(std::path::Path::new(&k.project_path), std::path::Path::new(&k.worktree), &run_id).await;
        }
        // PLQ-595 (D11): a private conversation's run leaves no session and no scratch folder
        if let Some(sid) = k.session_id.as_deref().filter(|_| k.private) {
            tracing::info!(run = %run_id, "runner: the resume window of a private conversation's run ended; its session is removed");
            let _ = d.kill(sid, None, true).await;
        }
        if let Some(dir) = scratch {
            let _ = tokio::fs::remove_dir_all(&dir).await;
        }
    });
}

/// `git worktree add --detach <wt> HEAD` in the mapped repository.
async fn add_worktree(repo: &std::path::Path, wt: &std::path::Path) -> anyhow::Result<()> {
    if let Some(parent) = wt.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let _ = std::fs::remove_dir_all(wt);
    let out = tokio::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["worktree", "add", "--detach"])
        .arg(wt)
        .arg("HEAD")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .await?;
    if !out.status.success() {
        anyhow::bail!("{}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(())
}

/// The end of a parallel run's temporary worktree (PLQ-611, §10.3): what it holds (commits on its
/// detached HEAD, uncommitted and untracked files) goes on `refs/hive/runs/<runId>` in the shared
/// repository, then the worktree is removed. When that cannot be saved the worktree stays on disk
/// (a warning names it): nothing the agent wrote is deleted unsaved. Returns the saved commit.
async fn finish_worktree(repo: &std::path::Path, wt: &std::path::Path, run_id: &str) -> Option<String> {
    if !wt.exists() {
        // never created (`git worktree add` failed): only the registration may need pruning
        remove_worktree(repo, wt).await;
        return None;
    }
    match crate::review_git::keep_worktree_state(wt, run_id).await {
        Ok(saved) => {
            if let Some(sha) = &saved {
                tracing::info!(run = %run_id, commit = %sha, "runner: a parallel run's worktree is kept on refs/hive/runs/{run_id}");
            }
            remove_worktree(repo, wt).await;
            saved
        }
        Err(e) => {
            tracing::warn!(error = %e, run = %run_id, worktree = %wt.display(), "runner: could not save a parallel run's worktree; it stays on disk");
            None
        }
    }
}

async fn remove_worktree(repo: &std::path::Path, wt: &std::path::Path) {
    let ok = tokio::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["worktree", "remove", "--force"])
        .arg(wt)
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !ok {
        let _ = tokio::fs::remove_dir_all(wt).await;
        let _ = tokio::process::Command::new("git").arg("-C").arg(repo).args(["worktree", "prune"]).output().await;
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::{
        add_worktree, attachment_url, device_settings_for, finish_worktree, github_slug, job_isolation, mapped_path, session_idempotency_key, Job, JobRepo,
    };
    use crate::workspace::IntegrationSettings;
    use serde_json::json;
    use std::collections::BTreeMap;

    fn git(cwd: &std::path::Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(cwd)
            .args(args)
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@t")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@t")
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// PLQ-611: a parallel run's worktree is removed only after its changes are on a hidden ref
    #[tokio::test]
    async fn a_parallel_run_worktree_is_removed_only_after_its_changes_are_kept() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "init"]);

        let wt = dir.path().join("worktrees").join("run-1");
        add_worktree(&repo, &wt).await.unwrap();
        std::fs::write(wt.join("a.txt"), "two\n").unwrap();
        std::fs::write(wt.join("b.txt"), "untracked\n").unwrap();
        let saved = finish_worktree(&repo, &wt, "run-1").await;
        assert!(saved.is_some());
        assert!(!wt.exists(), "the worktree is removed");
        assert!(!git(&repo, &["worktree", "list"]).contains("run-1"));
        assert_eq!(git(&repo, &["show", "refs/hive/runs/run-1:a.txt"]), "two");
        assert_eq!(git(&repo, &["show", "refs/hive/runs/run-1:b.txt"]), "untracked");

        // an untouched worktree leaves no ref behind
        let clean = dir.path().join("worktrees").join("run-2");
        add_worktree(&repo, &clean).await.unwrap();
        assert_eq!(finish_worktree(&repo, &clean, "run-2").await, None);
        assert!(!clean.exists());
        assert!(git(&repo, &["for-each-ref", "refs/hive/runs/run-2"]).is_empty());

        // what cannot be saved is not deleted
        let broken = dir.path().join("worktrees").join("run-3");
        add_worktree(&repo, &broken).await.unwrap();
        std::fs::write(broken.join("c.txt"), "unsaved work\n").unwrap();
        std::fs::remove_file(broken.join(".git")).unwrap();
        assert_eq!(finish_worktree(&repo, &broken, "run-3").await, None);
        assert!(broken.join("c.txt").exists(), "the worktree stays on disk");

        // a worktree that was never created is only pruned
        assert_eq!(finish_worktree(&repo, &dir.path().join("worktrees").join("run-4"), "run-4").await, None);
    }

    #[test]
    fn device_settings_prefer_integrations_and_fall_back_to_the_old_field() {
        let on = |export, import| Some(IntegrationSettings { export, import });
        let both = json!({"herdr": {"export": true, "import": true}, "integrations": {"herdr": {"export": false, "import": true}}});
        assert_eq!(device_settings_for(&both, "herdr"), on(false, true));
        assert_eq!(device_settings_for(&json!({"herdr": {"export": true, "import": false}}), "herdr"), on(true, false));
        assert_eq!(device_settings_for(&json!({"integrations": {"herdr": {"import": true}}}), "herdr"), on(false, true));
        assert_eq!(device_settings_for(&json!({"integrations": {}}), "herdr"), None);
        assert_eq!(device_settings_for(&both, "orca"), None);
    }

    fn repo(id: &str, primary: bool) -> JobRepo {
        JobRepo { id: id.into(), project_id: Some("p1".into()), name: Some(format!("Repo {id}")), slug: None, github_repo: None, primary }
    }

    fn mp(
        projects: &BTreeMap<String, String>,
        repos: &BTreeMap<String, String>,
        project_id: Option<&str>,
        repo: Option<&JobRepo>,
    ) -> Result<Option<String>, String> {
        mapped_path(projects, repos, project_id, repo, |_| None)
    }

    #[test]
    fn github_slugs() {
        assert_eq!(github_slug("https://github.com/Acme/Payments.git").as_deref(), Some("acme/payments"));
        assert_eq!(github_slug("git@github.com:acme/payments.git").as_deref(), Some("acme/payments"));
        assert_eq!(github_slug("ssh://git@github.com/acme/payments/").as_deref(), Some("acme/payments"));
        assert_eq!(github_slug("https://gitlab.com/acme/payments.git"), None);
        assert_eq!(github_slug("https://github.com/acme"), None);
    }

    #[test]
    fn primary_fallback_refuses_another_checkout() {
        let projects = BTreeMap::from([("p1".to_string(), "/old".to_string())]);
        let mut primary = repo("r1", true);
        primary.github_repo = Some("acme/payments".into());
        // the project path is a checkout of the former primary repository: never used for the new one
        let err = mapped_path(&projects, &BTreeMap::new(), Some("p1"), Some(&primary), |_| Some("git@github.com:acme/gateway.git".into())).unwrap_err();
        assert!(err.contains("acme/gateway") && err.contains("Repo r1"), "{err}");
        // the same repository, or an origin that is not on GitHub / unreadable, keeps the fallback
        let same = mapped_path(&projects, &BTreeMap::new(), Some("p1"), Some(&primary), |_| Some("https://github.com/ACME/payments".into()));
        assert_eq!(same, Ok(Some("/old".into())));
        assert_eq!(mapped_path(&projects, &BTreeMap::new(), Some("p1"), Some(&primary), |_| None), Ok(Some("/old".into())));
        // an explicit repository path is the user's choice and is not checked
        let repos = BTreeMap::from([("r1".to_string(), "/mine".to_string())]);
        assert_eq!(mapped_path(&projects, &repos, Some("p1"), Some(&primary), |_| Some("git@github.com:acme/gateway.git".into())), Ok(Some("/mine".into())));
    }

    #[test]
    fn repo_paths_with_project_fallback() {
        let projects = BTreeMap::from([("p1".to_string(), "/old".to_string())]);
        let repos = BTreeMap::from([("r2".to_string(), "/payments".to_string())]);
        // a mapped repository wins
        assert_eq!(mp(&projects, &repos, Some("p1"), Some(&repo("r2", false))), Ok(Some("/payments".into())));
        // the primary repository falls back to the old project key
        assert_eq!(mp(&projects, &repos, Some("p1"), Some(&repo("r1", true))), Ok(Some("/old".into())));
        assert_eq!(mp(&projects, &repos, None, Some(&repo("r1", true))), Ok(Some("/old".into())), "the repository names its project");
        // any other repository never borrows the project path
        let err = mp(&projects, &repos, Some("p1"), Some(&repo("r3", false))).unwrap_err();
        assert!(err.contains("Repo r3"), "{err}");
        assert!(mp(&BTreeMap::new(), &repos, Some("p1"), Some(&repo("r1", true))).is_err());
        // no routed repository: the project key as before PLQ-455
        assert_eq!(mp(&projects, &repos, Some("p1"), None), Ok(Some("/old".into())));
        assert_eq!(mp(&projects, &repos, Some("p9"), None), Ok(None));
        assert_eq!(mp(&projects, &repos, None, None), Ok(None));
    }

    #[test]
    fn job_network_becomes_the_session_network() {
        use crate::types::{NetworkMode, NetworkOption};
        let base = json!({"runId": "r", "agentId": "a", "orgId": "o", "actingUserId": "u", "prompt": "p"});
        let job: Job = serde_json::from_value(base.clone()).unwrap();
        assert!(job_isolation(&job).is_none(), "no network field: the daemon default, as before");
        let mut with = base;
        with["network"] = json!({"mode": "proxy", "allow": ["hive.example.com", "*.corp.example"], "includeDefaults": false});
        let job: Job = serde_json::from_value(with).unwrap();
        let iso = job_isolation(&job).unwrap();
        let Some(NetworkOption::Policy(p)) = iso.network else { panic!("a policy object") };
        assert_eq!(p.mode, NetworkMode::Proxy);
        assert_eq!(p.allow.as_deref(), Some(&["hive.example.com".to_string(), "*.corp.example".to_string()][..]));
        assert_eq!(p.include_defaults, Some(false));
        assert_eq!(p.mcp_origins, None);
        assert!(iso.sandbox.is_none() && iso.run_as_key.is_none() && iso.required.is_none(), "only the network changes");
        // PLQ-560 (feature egress_mcp): the server pins the origin of the job's MCP URL
        let mut pinned = json!({"runId": "r", "agentId": "a", "orgId": "o", "actingUserId": "u", "prompt": "p"});
        pinned["network"] = json!({"mode": "proxy", "includeDefaults": true, "mcpOrigins": ["https://hive.example-c.ts.net"]});
        let job: Job = serde_json::from_value(pinned).unwrap();
        let Some(NetworkOption::Policy(p)) = job_isolation(&job).unwrap().network else { panic!("a policy object") };
        assert_eq!(p.mcp_origins.as_deref(), Some(&["https://hive.example-c.ts.net".to_string()][..]));
    }

    #[test]
    fn a_continued_run_gets_a_new_session() {
        let base = json!({"runId": "r", "agentId": "a", "orgId": "o", "actingUserId": "u", "prompt": "p"});
        let job: Job = serde_json::from_value(base.clone()).unwrap();
        assert_eq!(session_idempotency_key(&job), "r", "without an execution key: the run id, as before");
        let mut first = base.clone();
        first["idempotencyKey"] = json!("r");
        let mut continued = base;
        continued["idempotencyKey"] = json!("r:mx7b7zcl");
        let first: Job = serde_json::from_value(first).unwrap();
        let continued: Job = serde_json::from_value(continued).unwrap();
        assert_eq!(session_idempotency_key(&first), "r");
        assert_eq!(session_idempotency_key(&continued), "r:mx7b7zcl", "the continuation must not get the first session back");
    }

    #[test]
    fn attachment_urls_stay_on_the_server() {
        let server = "https://hive.example.com:10000";
        let (u, token) = attachment_url(server, "/api/chat/attachments/a1/x.pdf?exp=1&sig=abc").unwrap();
        assert_eq!(u.as_str(), "https://hive.example.com:10000/api/chat/attachments/a1/x.pdf?exp=1&sig=abc");
        assert!(!token, "signed links never carry the device token");
        let (_, token) = attachment_url(server, "/api/files/x").unwrap();
        assert!(token);
        assert!(attachment_url(server, "https://hive.example.com:10000/api/chat/attachments/a/b?sig=1").is_ok());
        for bad in [
            "https://hive.example.com:10000.evil.example/x",
            "https://evil.example/api/chat/attachments/a?sig=1",
            "http://hive.example.com:10000/x",
            "https://hive.example.com:10001/x",
            "//evil.example/x",
            "file:///etc/passwd",
        ] {
            assert!(attachment_url(server, bad).is_err(), "{bad}");
        }
    }
}
