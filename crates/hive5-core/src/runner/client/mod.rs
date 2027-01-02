mod attachments;
mod browser;
mod cleanup;
mod command_check;
mod control;
mod environment;
mod events;
mod jobs;
mod live;
mod preview;
mod replay;
mod server;
mod session;
mod ws_queue;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rand::Rng;
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::Message;

use crate::daemon::Daemon;
use crate::runner::outbox::{Outbox, RunsFile};
use crate::runner::{RunnerConfig, RunnerShared};
use crate::types::{CoreEvent, EventFilter, Labels, PermissionMode, RunnerState, SystemPromptMode};

const KEPT_SWEEP_EVERY: Duration = Duration::from_secs(5);
const LAZY_SAVE_EVERY: Duration = Duration::from_secs(2);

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

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobRepo {
    id: String,
    project_id: Option<String>,
    name: Option<String>,
    slug: Option<String>,
    github_repo: Option<String>,
    #[serde(default)]
    primary: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobMcp {
    url: String,
    token: String,
}

const REDACTED: &str = "<redacted>";

impl std::fmt::Debug for JobMcp {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("JobMcp").field("url", &self.url).field("token", &REDACTED).finish()
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobAttachment {
    name: String,
    mime_type: String,
    url: String,
    sha256: Option<String>,
}

#[derive(Clone, Deserialize)]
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
    repo: Option<JobRepo>,
    workspace: Option<String>,
    mcp: Option<JobMcp>,
    attachments: Option<Vec<JobAttachment>>,
    max_turns: Option<u32>,
    system_prompt_mode: Option<SystemPromptMode>,
    idempotency_key: Option<String>,
    recovery_prompt: Option<String>,
    cwd_source: Option<String>,
    guards: Option<crate::types::GuardSpec>,
    network: Option<crate::types::NetworkPolicy>,
    sandbox: Option<crate::runner::sandbox::JobSandbox>,
    resume_window_ms: Option<u64>,
    continues_run_id: Option<String>,
    private_conversation: Option<JobPrivateConversation>,
    allowed_tools: Option<Vec<String>>,
    skills: Option<Vec<crate::session_skills::SessionSkill>>,
    environment: Option<crate::environment::EnvironmentSpec>,
}

impl std::fmt::Debug for Job {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Job")
            .field("run_id", &self.run_id)
            .field("agent_id", &self.agent_id)
            .field("org_id", &self.org_id)
            .field("acting_user_id", &self.acting_user_id)
            .field("prompt", &REDACTED)
            .field("system_prompt", &self.system_prompt.as_ref().map(|_| REDACTED))
            .field("recovery_prompt", &self.recovery_prompt.as_ref().map(|_| REDACTED))
            .field("provider", &self.provider)
            .field("model", &self.model)
            .field("permission_mode", &self.permission_mode)
            .field("project_id", &self.project_id)
            .field("resume_session_id", &self.resume_session_id)
            .field("mcp", &self.mcp)
            .field("idempotency_key", &self.idempotency_key)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobPrivateConversation {
    channel_id: String,
}

enum Outcome {
    Stop(RunnerState, Option<String>),
    Reconnect(Option<String>),
    RetrySlowly(Option<String>),
}

struct StartDone {
    run_id: String,
    result: Result<(String, String), (&'static str, String)>,
    snapshot: Option<(String, crate::review_git::StartSnapshot)>,
}

struct Runner {
    d: Arc<Daemon>,
    shared: Arc<RunnerShared>,
    conn: Connection,
    cfg: RunnerConfig,
    runs: RunsFile,
    saver: watch::Sender<Option<RunsFile>>,
    outbox: Arc<Outbox>,
    replays: HashMap<String, replay::Replay>,
    replay_generation: u64,
    replay_tx: Option<mpsc::UnboundedSender<replay::ReplayDone>>,
    ws_tx: Option<ws_queue::WsTx>,
    pending_text: HashMap<String, (String, Instant)>,
    starting: HashMap<String, Vec<Arc<CoreEvent>>>,
    registry: Arc<crate::runner::registry::RunRegistry>,
    controls: mpsc::UnboundedSender<control::Control>,
    start_tx: mpsc::UnboundedSender<StartDone>,
    dirty: bool,
    lazy_dirty: bool,
    saved_at: Instant,
    local_sessions: bool,
    claude_sessions: bool,
    local_live: bool,
    local_orca: bool,
    local_rex: bool,
    local_orca_live: bool,
    orca_handoff: bool,
    result_snapshots: bool,
    provider_status: bool,
    provider_limits: bool,
    host_metrics: bool,
    server_updates: bool,
    provider_login: bool,
    resume_window: bool,
    private_retention: bool,
    logins: Arc<crate::provider_login::Logins>,
    live: Arc<std::sync::Mutex<HashMap<String, String>>>,
    previews: preview::Previews,
    self_update: crate::runner::self_update::SelfUpdate,
}

const LIVE_OWNER: &str = "runner";
const MAX_BACKOFF: Duration = Duration::from_secs(30);

async fn load_runs(dir: PathBuf) -> Result<(RunsFile, Outbox, bool), String> {
    tokio::task::spawn_blocking(move || {
        let outbox = Outbox::open(&dir.join("outbox")).map_err(|e| format!("Cannot open the runner queue: {e}"))?;
        let mut runs = RunsFile::load(&dir.join("runs.json"));
        let caught_up = runs.catch_up_with(&outbox);
        Ok((runs, outbox, caught_up))
    })
    .await
    .map_err(|e| format!("Cannot read the runner queue: {e}"))?
}

pub async fn run(d: Arc<Daemon>, shared: Arc<RunnerShared>, mut stop: watch::Receiver<bool>, conn: Connection, saver: watch::Sender<Option<RunsFile>>) {
    let (runs, outbox, caught_up) = match load_runs(d.paths.runner_dir()).await {
        Ok(loaded) => loaded,
        Err(e) => {
            shared.set_state(RunnerState::Offline, Some(e));
            return;
        }
    };
    let mut labels = Labels::new();
    labels.insert("hive.source".into(), "runner".into());
    let from = if runs.cursor > 0 && runs.cursor <= d.bus.head_seq() { Some(runs.cursor) } else { None };
    let bus_owner = d.clone();
    let sub = tokio::task::spawn_blocking(move || {
        bus_owner
            .bus
            .subscribe_internal(EventFilter { from_seq: from, labels: Some(labels.clone()), ..Default::default() })
            .or_else(|_| bus_owner.bus.subscribe_internal(EventFilter { labels: Some(labels), ..Default::default() }))
    })
    .await;
    let Ok(Ok((sub_id, mut bus_rx))) = sub else { return };
    let (start_tx, mut start_rx) = mpsc::unbounded_channel();
    let mut r = Runner {
        cfg: RunnerConfig::load(&d.paths),
        controls: control::spawn_control_worker(d.clone()),
        registry: d.run_registry.clone(),
        d,
        shared,
        conn,
        runs,
        saver,
        outbox: Arc::new(outbox),
        replays: HashMap::new(),
        replay_generation: 0,
        replay_tx: None,
        ws_tx: None,
        pending_text: HashMap::new(),
        starting: HashMap::new(),
        start_tx,
        dirty: caught_up,
        lazy_dirty: false,
        saved_at: Instant::now(),
        local_sessions: false,
        claude_sessions: false,
        local_live: false,
        local_orca: false,
        local_rex: false,
        local_orca_live: false,
        orca_handoff: false,
        result_snapshots: false,
        provider_status: false,
        provider_limits: false,
        host_metrics: false,
        server_updates: false,
        provider_login: false,
        resume_window: false,
        private_retention: false,
        logins: Arc::default(),
        live: Arc::default(),
        previews: preview::Previews::default(),
        self_update: crate::runner::self_update::SelfUpdate::from_env(),
    };
    r.update_active();
    r.sweep_kept();
    let mut backoff = Duration::from_secs(1);
    let mut parked: Option<(RunnerState, Option<String>)> = None;
    let mut sweep = tokio::time::interval(KEPT_SWEEP_EVERY);
    loop {
        if stopping(&stop) {
            break;
        }
        if let Some((state, err)) = parked.clone() {
            r.shared.set_state(state, err);
            tokio::select! {
                Some(ev) = bus_rx.recv() => r.on_event(&ev),
                Some(done) = start_rx.recv() => r.on_start_done(done),
                _ = sweep.tick() => r.sweep_kept(),
                _ = stop.changed() => {}
            }
            r.save_if_dirty();
            continue;
        }
        r.shared.set_state(RunnerState::Connecting, None);
        r.cfg = RunnerConfig::load(&r.d.paths);
        let connected = tokio::select! {
            c = connect(&r.conn) => c,
            _ = stop.changed() => Err(ConnectError::Other("Stopping".into())),
        };
        let outcome = match connected {
            Ok(ws) => {
                backoff = Duration::from_secs(1);
                r.session(ws, &mut bus_rx, &mut start_rx, &mut stop).await
            }
            Err(ConnectError::Unauthorized) => Outcome::Stop(RunnerState::Unauthorized, Some("The server rejected the device token".into())),
            Err(ConnectError::Other(e)) => Outcome::Reconnect(Some(e)),
        };
        r.ws_tx = None;
        if matches!(outcome, Outcome::RetrySlowly(_)) {
            backoff = MAX_BACKOFF;
        }
        match outcome {
            Outcome::Stop(state, err) => parked = Some((state, err)),
            Outcome::Reconnect(err) | Outcome::RetrySlowly(err) => {
                if stopping(&stop) {
                    break;
                }
                r.shared.set_state(RunnerState::Offline, err);
                let jitter = rand::thread_rng().gen_range(0.8..1.2);
                let wait = backoff.mul_f64(jitter);
                backoff = (backoff * 2).min(MAX_BACKOFF);
                r.wait_offline(Instant::now() + wait, &mut bus_rx, &mut start_rx, &mut stop).await;
                r.save_if_dirty();
            }
        }
    }
    r.shut_down(&mut start_rx, &sub_id);
}

impl Runner {
    async fn wait_offline(
        &mut self,
        until: Instant,
        bus_rx: &mut mpsc::UnboundedReceiver<Arc<CoreEvent>>,
        start_rx: &mut mpsc::UnboundedReceiver<StartDone>,
        stop: &mut watch::Receiver<bool>,
    ) {
        loop {
            tokio::select! {
                () = tokio::time::sleep_until(until) => break,
                Some(ev) = bus_rx.recv() => self.on_event(&ev),
                Some(done) = start_rx.recv() => self.on_start_done(done),
                _ = stop.changed() => break,
            }
        }
    }
}

pub(crate) fn spawn_runs_saver(path: PathBuf) -> (watch::Sender<Option<RunsFile>>, tokio::task::JoinHandle<()>) {
    let (tx, mut rx) = watch::channel::<Option<RunsFile>>(None);
    let task = tokio::spawn(async move {
        while rx.changed().await.is_ok() {
            let snapshot = rx.borrow_and_update().clone();
            if let Some(snapshot) = snapshot {
                let path = path.clone();
                if let Err(e) = tokio::task::spawn_blocking(move || snapshot.save(&path)).await {
                    tracing::warn!(error = %e, "runner runs.json write task failed");
                }
            }
        }
    });
    (tx, task)
}

pub(super) fn stopping(stop: &watch::Receiver<bool>) -> bool {
    *stop.borrow() || stop.has_changed().is_err()
}

enum ConnectError {
    Unauthorized,
    Other(String),
}

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect(c: &Connection) -> Result<Ws, ConnectError> {
    connect_with(c, &[]).await
}

async fn connect_with(c: &Connection, headers: &[(&'static str, &str)]) -> Result<Ws, ConnectError> {
    let mut req = c.url.as_str().into_client_request().map_err(|e| ConnectError::Other(e.to_string()))?;
    let auth = HeaderValue::from_str(&format!("Bearer {}", c.token)).map_err(|_| ConnectError::Other("invalid token".into()))?;
    req.headers_mut().insert("Authorization", auth);
    req.headers_mut().insert("User-Agent", HeaderValue::from_static(concat!("hive5-core/", env!("CARGO_PKG_VERSION"))));
    for (name, value) in headers {
        req.headers_mut().insert(*name, HeaderValue::from_str(value).map_err(|_| ConnectError::Other("invalid header".into()))?);
    }
    match tokio::time::timeout(Duration::from_secs(20), tokio_tungstenite::connect_async(req)).await {
        Err(_) => Err(ConnectError::Other("Timed out connecting to the server".into())),
        Ok(Err(tokio_tungstenite::tungstenite::Error::Http(resp))) if resp.status() == 401 || resp.status() == 403 => Err(ConnectError::Unauthorized),
        Ok(Err(e)) => Err(ConnectError::Other(format!("No connection to the server: {e}"))),
        Ok(Ok((ws, _))) => Ok(ws),
    }
}

impl Runner {
    fn shut_down(&mut self, start_rx: &mut mpsc::UnboundedReceiver<StartDone>, sub_id: &str) {
        start_rx.close();
        while let Ok(done) = start_rx.try_recv() {
            self.on_start_done(done);
        }
        self.flush_all_text();
        self.save();
        self.d.bus.unsubscribe(sub_id, None);
        self.shared.set_state(RunnerState::Disabled, None);
    }

    fn send(&self, msg: &Value) {
        if let Some(tx) = &self.ws_tx {
            let _ = tx.send(Message::Text(msg.to_string().into()));
        }
    }

    fn save(&mut self) {
        self.runs.daemon_id = Some(self.d.daemon_id.clone());
        self.saver.send_replace(Some(self.runs.clone()));
        self.dirty = false;
        self.lazy_dirty = false;
        self.saved_at = Instant::now();
    }

    fn save_if_dirty(&mut self) {
        if self.dirty || (self.lazy_dirty && self.saved_at.elapsed() >= LAZY_SAVE_EVERY) {
            self.save();
        }
    }

    fn active_runs(&self) -> usize {
        self.runs.runs.values().filter(|r| !r.finished).count()
    }

    fn update_active(&self) {
        self.shared.set_active(u32::try_from(self.active_runs()).unwrap_or(u32::MAX));
    }
}

fn close_outcome(code: u16, reason: &str) -> Outcome {
    match code {
        4401 => Outcome::Stop(RunnerState::Unauthorized, Some("The server rejected the device token".into())),
        4403 => Outcome::Stop(RunnerState::Revoked, Some("The device was disconnected from Hive5".into())),
        4426 => Outcome::Stop(RunnerState::Offline, Some("This Hive5 app is too old for the server; update the Hive5 app".into())),
        4409 => Outcome::Stop(RunnerState::Offline, Some("Another instance uses this device token".into())),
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

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}
