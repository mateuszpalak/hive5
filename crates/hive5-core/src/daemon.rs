//! The daemon core: session registry, status machine, approvals, recovery and the operations
//! behind the JSON-RPC methods (docs/HIVE5-CORE.md §4–§9). Transport lives in `rpc`.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{oneshot, watch};

use crate::agent::policy::{self, Decision};
use crate::agent::{self, AgentHandle};
use crate::bus::Bus;
use crate::config::Config;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation::{self, Caps, UidAllocator};
use crate::journal::JournalOptions;
use crate::paths::Paths;
use crate::protocol::{DaemonInfo, IsolationInfo, SandboxKind, SessionsCounts};
use crate::rpc::conn::{AttachMode, AttachmentInfo, ConnHandle};
use crate::session::{self, ApprovalAnswer, DetachReason, PendingApproval, PrivateState, Session, SessionFile, SessionState};
use crate::store;
use crate::terminal::{self, Terminal};
use crate::types::*;
use crate::util::{now_iso, parse_iso, short_id};

pub struct DaemonOptions {
    pub paths: Paths,
    pub config: Config,
    /// absolute path of the hive5-core binary (for the `mcp-permission` MCP server)
    pub self_exe: PathBuf,
    pub runner: bool,
}

pub struct Daemon {
    pub paths: Paths,
    pub cfg: Config,
    pub self_exe: PathBuf,
    pub daemon_id: String,
    pub started_at: String,
    pub bus: Bus,
    pub caps: Caps,
    pub uids: UidAllocator,
    pub daemon_env: HashMap<String, String>,
    pub runner_enabled: bool,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    agents: Mutex<HashMap<String, AgentHandle>>,
    terminals: Mutex<HashMap<String, Arc<Terminal>>>,
    /// running egress proxies by session id (§9.7)
    egress: Mutex<HashMap<String, crate::egress::EgressProxy>>,
    extra_roots: RwLock<Vec<PathBuf>>,
    shutdown_tx: watch::Sender<bool>,
    closed_tx: watch::Sender<bool>,
    pub runner: Mutex<Option<crate::runner::RunnerHandle>>,
    /// herdr integration state (§17)
    pub herdr: crate::herdr::HerdrHub,
    /// live views of / typing into imported herdr sessions (§17.8, PLQ-470)
    pub herdr_live: Arc<crate::herdr_live::LiveHub>,
    /// Orca integration state (§17.9, PLQ-544 import, PLQ-545 export and live view)
    pub orca: crate::workspace::ImportHub,
    /// Rex integration state (§17.10, PLQ-547: import, export, live view)
    pub rex: crate::workspace::ImportHub,
}

fn status_name(s: SessionStatus) -> &'static str {
    s.as_str()
}

impl Daemon {
    pub fn new(opts: DaemonOptions) -> anyhow::Result<Arc<Self>> {
        let paths = opts.paths;
        store::ensure_private_dir(&paths.state)?;
        for d in [paths.sessions(), paths.logs(), paths.scratch(), paths.downloads(), paths.runner_dir()] {
            store::ensure_private_dir(&d)?;
        }
        let cfg = opts.config;
        #[cfg(unix)]
        if nix::unistd::geteuid().is_root() && cfg.isolation.run_as.enabled {
            // run-as sessions must traverse <state> to reach their HOME and exchange dir; every
            // daemon-private entry below stays 0700/0600 (sessions/, journal, uids.json …)
            store::set_mode(&paths.state, 0o711)?;
            for d in [paths.homes(), paths.session_runs()] {
                std::fs::create_dir_all(&d)?;
                let _ = nix::unistd::chown(&d, Some(nix::unistd::Uid::from_raw(0)), Some(nix::unistd::Gid::from_raw(0)));
                store::set_mode(&d, 0o711)?;
            }
        }
        let jopts = JournalOptions {
            max_events: cfg.journal.max_events.max(1),
            max_age: Duration::from_secs(cfg.journal.max_age_days.max(1) * 86_400),
            ..Default::default()
        };
        let bus = Bus::open(&paths.journal(), paths.sessions(), jopts)?;
        let uids = UidAllocator::open(paths.uids_json(), cfg.isolation.run_as.uid_range);
        let (shutdown_tx, _) = watch::channel(false);
        let (closed_tx, _) = watch::channel(false);
        let daemon_env: HashMap<String, String> = std::env::vars().collect();
        let mut caps = Caps::probe();
        caps.cgroup = crate::cgroup::probe(&cfg.isolation.cgroup, &daemon_env);
        caps.seccomp = caps.bwrap.as_deref().is_some_and(|b| isolation::seccomp_works(&opts.self_exe, b));
        let d = Arc::new(Self {
            daemon_id: uuid::Uuid::new_v4().to_string(),
            started_at: now_iso(),
            bus,
            caps,
            uids,
            daemon_env,
            runner_enabled: opts.runner,
            sessions: Mutex::new(HashMap::new()),
            agents: Mutex::new(HashMap::new()),
            terminals: Mutex::new(HashMap::new()),
            egress: Mutex::new(HashMap::new()),
            extra_roots: RwLock::new(Vec::new()),
            shutdown_tx,
            closed_tx,
            runner: Mutex::new(None),
            herdr: crate::herdr::HerdrHub::default(),
            herdr_live: Arc::default(),
            orca: crate::workspace::ImportHub::new(crate::workspace::orca::ID),
            rex: crate::workspace::ImportHub::new(crate::workspace::rex::ID),
            self_exe: opts.self_exe,
            paths,
            cfg,
        });
        d.refresh_herdr_settings();
        d.refresh_orca_settings();
        d.refresh_rex_settings();
        Ok(d)
    }

    // ---- small accessors ---------------------------------------------------------------------

    pub fn shutdown_signal(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    /// Fires when shutdown completed (listener and connections close).
    pub fn closed_signal(&self) -> watch::Receiver<bool> {
        self.closed_tx.subscribe()
    }

    pub fn is_shutting_down(&self) -> bool {
        *self.shutdown_tx.borrow()
    }

    /// Workspace roots: config (or a default) + runner project paths + scratch + the runner's
    /// worktrees of parallel runs (PLQ-617: a state dir outside the configured roots refused them).
    pub fn workspace_roots(&self) -> Vec<PathBuf> {
        let mut roots = self.cfg.workspace_roots.clone();
        if roots.is_empty() {
            if let Some(home) = self.daemon_env.get("HOME").filter(|h| !h.is_empty() && h.as_str() != "/") {
                roots.push(PathBuf::from(home));
            }
        }
        roots.push(self.paths.scratch());
        roots.push(self.paths.worktrees());
        roots.extend(self.extra_roots.read().unwrap_or_else(|e| e.into_inner()).iter().cloned());
        roots
    }

    pub fn set_extra_roots(&self, roots: Vec<PathBuf>) {
        *self.extra_roots.write().unwrap_or_else(|e| e.into_inner()) = roots;
    }

    /// Attachment paths may live in a workspace root or the download dir.
    pub fn attachment_allowed(&self, canon: &Path) -> bool {
        let mut roots = self.workspace_roots();
        roots.push(self.paths.downloads());
        isolation::inside_roots(&roots, canon)
    }

    pub fn get(&self, id: &str) -> RpcResult<Arc<Session>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned().ok_or_else(|| RpcError::session_not_found(id))
    }

    pub fn all_sessions(&self) -> Vec<Arc<Session>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect()
    }

    fn agent_handle(&self, id: &str) -> Option<AgentHandle> {
        self.agents.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned()
    }

    fn terminal(&self, id: &str) -> Option<Arc<Terminal>> {
        self.terminals.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned()
    }

    fn register(&self, s: &Arc<Session>) {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner()).insert(s.id.clone(), s.clone());
    }

    fn unregister(&self, id: &str) {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        self.agents.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        self.terminals.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    }

    pub fn forget_agent(&self, id: &str) {
        self.agents.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    }

    // ---- events & status ---------------------------------------------------------------------

    /// Emit a session event (journal + subscriptions) and track the session's `lastSeq`.
    pub fn emit(&self, s: &Session, st: &mut SessionState, kind: &str, data: Value) -> u64 {
        let ev = self.bus.publish(Some((&s.id, &st.info.labels)), kind, data);
        st.info.last_seq = ev.seq;
        ev.seq
    }

    pub fn emit_server(&self, kind: &str, data: Value) {
        self.bus.publish(None, kind, data);
    }

    pub fn set_status(&self, s: &Session, st: &mut SessionState, status: SessionStatus, reason: Option<String>) {
        let previous = st.info.status;
        if previous == status && st.info.status_reason == reason {
            return;
        }
        st.info.status = status;
        st.info.status_reason = reason.clone();
        st.info.updated_at = now_iso();
        let lifecycle = st.info.lifecycle;
        self.emit(s, st, "session.status", json!({"status": status, "previous": previous, "reason": reason, "lifecycle": lifecycle}));
    }

    pub fn set_lifecycle(&self, s: &Session, st: &mut SessionState, lifecycle: Lifecycle) {
        if st.info.lifecycle == lifecycle {
            return;
        }
        st.info.lifecycle = lifecycle;
        st.info.updated_at = now_iso();
        if matches!(lifecycle, Lifecycle::Exited | Lifecycle::Suspended) {
            st.info.pid = None;
        }
        if lifecycle == Lifecycle::Exited {
            self.stop_egress(&s.id);
            // kill what is left in the session's cgroup / scopes and remove them (§9.5)
            self.caps.cgroup.release(&s.id);
        }
        let status = st.info.status;
        let reason = st.info.status_reason.clone();
        self.emit(s, st, "session.status", json!({"status": status, "previous": status, "reason": reason, "lifecycle": lifecycle}));
    }

    /// Resolve every pending approval as `cancelled` (Claude gets a deny with `message`).
    pub fn cancel_approvals(&self, s: &Session, st: &mut SessionState, message: &str) {
        let pending: Vec<PendingApproval> = st.pending.drain().map(|(_, p)| p).collect();
        if pending.is_empty() {
            return;
        }
        for p in pending {
            let rid = p.approval.request_id.clone();
            self.emit(s, st, "approval.resolved", json!({"requestId": rid, "decision": "cancelled", "message": message, "decidedBy": null}));
            remember_decided(&mut st.private, &rid);
            let _ = p.tx.send(ApprovalAnswer::Deny { message: message.to_string() });
        }
        st.refresh_pending();
        if st.info.status == SessionStatus::Blocked {
            let working = st.info.agent.as_ref().is_some_and(|a| a.turn_in_progress);
            self.set_status(s, st, if working { SessionStatus::Working } else { SessionStatus::Idle }, None);
        }
    }

    // ---- session.start -----------------------------------------------------------------------

    pub async fn start_session(self: &Arc<Self>, p: SessionStartParams) -> RpcResult<(CoreSession, bool)> {
        self.start_session_with(p, Vec::new()).await
    }

    /// `session.start` with notices of the caller (the runner's sandbox notices, PLQ-554): they
    /// follow `session.created` as `agent.event {thinking}` and replace the generic "Sandbox
    /// unavailable" notice.
    pub async fn start_session_with(self: &Arc<Self>, p: SessionStartParams, notices: Vec<String>) -> RpcResult<(CoreSession, bool)> {
        if let Some(key) = p.idempotency_key.as_deref().filter(|k| !k.is_empty()) {
            if let Some(existing) = self.all_sessions().into_iter().find(|s| s.lock().private.idempotency_key.as_deref() == Some(key)) {
                return Ok((existing.snapshot(), false));
            }
        }
        if self.is_shutting_down() {
            return Err(RpcError::invalid_state(ErrorReason::ShuttingDown, "Hive5 Core is shutting down"));
        }
        let kind = match p.kind.as_str() {
            "agent" => SessionKind::Agent,
            "terminal" => SessionKind::Terminal,
            _ => return Err(RpcError::invalid_params_reason(ErrorReason::InvalidKind, "kind must be agent or terminal")),
        };
        let alive = self.all_sessions().iter().filter(|s| s.lock().info.lifecycle != Lifecycle::Exited).count();
        if alive >= self.cfg.max_sessions {
            return Err(RpcError::limit(ErrorReason::MaxSessions, "Session limit reached"));
        }
        let roots = self.workspace_roots();
        let cwd = isolation::confine(&roots, &p.cwd)?;
        if let Some(env) = &p.env {
            isolation::validate_request_env(env)?;
        }
        let id = format!("s_{}", uuid::Uuid::new_v4());
        let dir = self.paths.session_dir(&id);
        let mut plan = isolation::plan(&self.caps, &self.cfg, p.isolation.as_ref(), &roots, kind == SessionKind::Agent, |k| self.uids.uid_for(k))?;
        if p.agent.as_ref().and_then(|a| a.provider.as_deref()) == Some(agent::PROVIDER_CODEX) {
            plan.exempt_codex_from_seatbelt(&self.cfg, p.isolation.as_ref())?;
        }
        isolation::require_dropped_uid(&self.caps, &plan, kind)?;
        for extra in plan.readable.iter().chain(plan.writable.iter()) {
            if isolation::exposes_state(extra, &self.paths.state) {
                return Err(RpcError::invalid_params(format!(
                    "The extra path {} holds the Hive5 Core state directory (device token, other sessions) and cannot be given to a session",
                    extra.display()
                )));
            }
        }
        // PLQ-560: pinned MCP origins only for the session's own http MCP servers
        isolation::check_mcp_origins(&plan, p.agent.as_ref().and_then(|a| a.mcp_servers.as_ref()))?;

        let mut fixed: Vec<(&str, String)> = vec![("HIVE5_CORE_SESSION_ID", id.clone())];
        let ts = now_iso();
        let mut private = PrivateState { idempotency_key: p.idempotency_key.clone(), plan: plan.clone(), isolation: p.isolation.clone(), ..Default::default() };
        let (agent_info, terminal_info) = match kind {
            SessionKind::Agent => {
                let mut spec = p.agent.clone().ok_or_else(|| RpcError::invalid_params("agent: missing agent session spec"))?;
                validate_mcp_servers(spec.mcp_servers.as_ref())?;
                match spec.provider.as_deref() {
                    None | Some("claude") => spec.provider = None,
                    Some(agent::PROVIDER_CODEX) => {}
                    Some(other) => {
                        return Err(RpcError::invalid_params_reason(
                            ErrorReason::InvalidProvider,
                            format!("agent.provider: unsupported provider \"{other}\" (claude, codex)"),
                        ))
                    }
                }
                if let Some(home) = spec.codex_home.clone() {
                    if !Path::new(&home).is_absolute() {
                        return Err(RpcError::invalid_params("codexHome must be an absolute path"));
                    }
                    if plan.uid.is_some() {
                        let canon = isolation::confine_config_dir(&self.cfg, &roots, &self.paths.state, &home)?;
                        spec.codex_home = Some(canon.to_string_lossy().into_owned());
                    }
                    fixed.push(("CODEX_HOME", spec.codex_home.clone().unwrap_or(home)));
                }
                for src in spec.setting_sources.iter().flatten() {
                    if !matches!(src.as_str(), "user" | "project" | "local") {
                        return Err(RpcError::invalid_params(format!("settingSources: unknown settings source \"{src}\"")));
                    }
                }
                if let Some(dirs) = spec.plugin_dirs.take() {
                    let mut confined = Vec::with_capacity(dirs.len());
                    for d in dirs.iter().take(16) {
                        confined.push(isolation::confine(&roots, d)?.to_string_lossy().into_owned());
                    }
                    spec.plugin_dirs = Some(confined);
                }
                if let Some(dir) = spec.claude_config_dir.clone() {
                    if !Path::new(&dir).is_absolute() {
                        return Err(RpcError::invalid_params("claudeConfigDir must be an absolute path"));
                    }
                    if plan.uid.is_some() {
                        // the dir is handed over to the session uid: it must be a dedicated
                        // config dir under the configured roots (never /etc, never the state dir)
                        let canon = isolation::confine_config_dir(&self.cfg, &roots, &self.paths.state, &dir)?;
                        spec.claude_config_dir = Some(canon.to_string_lossy().into_owned());
                    }
                    fixed.push(("CLAUDE_CONFIG_DIR", spec.claude_config_dir.clone().unwrap_or(dir)));
                }
                fixed.push(("CLAUDE_CODE_ENTRYPOINT", "hive5-core".into()));
                fixed.push(("DISABLE_AUTOUPDATER", "1".into()));
                if let Some(uid) = plan.uid {
                    fixed.push(("HOME", self.paths.homes().join(uid.to_string()).to_string_lossy().into_owned()));
                }
                let info = CoreAgentInfo {
                    provider: spec.provider.clone(),
                    model: spec.model.clone(),
                    permission_mode: spec.permission_mode,
                    claude_session_id: spec.resume.clone(),
                    turns: 0,
                    turn_in_progress: false,
                    queued: 0,
                    usage: None,
                    last_result: None,
                    last_error: None,
                };
                private.agent_spec = Some(spec);
                (Some(info), None)
            }
            SessionKind::Terminal => {
                let spec = p.terminal.clone().unwrap_or_default();
                if plan.uid.is_some() {
                    // portable-pty cannot switch uids; plan() only allocates for agents
                }
                fixed.push(("TERM", "xterm-256color".into()));
                let command = terminal::resolve_command(&spec, &self.daemon_env);
                let info = CoreTerminalInfo {
                    command,
                    cols: spec.cols.unwrap_or(terminal::DEFAULT_COLS).clamp(2, 1000),
                    rows: spec.rows.unwrap_or(terminal::DEFAULT_ROWS).clamp(2, 500),
                    title: None,
                    exit_code: None,
                    controller: None,
                };
                private.terminal_spec = Some(spec);
                (None, Some(info))
            }
        };
        let env = isolation::build_env(&self.cfg, &self.daemon_env, p.env.as_ref(), &fixed)?;
        let env_keys: Vec<String> = env.keys().cloned().collect();
        private.env = env;

        let info = CoreSession {
            id: id.clone(),
            kind,
            name: p.name.clone(),
            labels: p.labels.clone().unwrap_or_default(),
            status: SessionStatus::Idle,
            status_reason: None,
            lifecycle: Lifecycle::Starting,
            cwd: cwd.to_string_lossy().into_owned(),
            pid: None,
            created_at: ts.clone(),
            updated_at: ts,
            ended_at: None,
            last_seq: 0,
            isolation: CoreIsolationApplied { uid: plan.uid, sandbox: plan.sandbox_name().into(), env_keys, cgroup: plan.cgroup_kind() },
            pending_approvals: vec![],
            agent: agent_info,
            terminal: terminal_info,
        };
        store::ensure_private_dir(&dir).map_err(|e| RpcError::internal(format!("Cannot create the session directory: {e}")))?;
        #[cfg(unix)]
        if let Some(uid) = plan.uid {
            // the session dir (session.json, journal) stays daemon-only; what the session uid
            // needs lives in its exchange dir (root-owned, readable by the uid's group only)
            self.prepare_exchange_dir(&id, uid)
                .map_err(|e| RpcError::spawn_failed(ErrorReason::IsolationUnavailable, format!("Cannot prepare the session exchange directory: {e}")))?;
            let home = self.paths.homes().join(uid.to_string());
            let mut dirs: Vec<&Path> = vec![&home, &cwd];
            let cfgdir = private.agent_spec.as_ref().and_then(|s| s.claude_config_dir.clone()).map(PathBuf::from);
            if let Some(c) = &cfgdir {
                dirs.push(c);
            }
            let codex_home = private.agent_spec.as_ref().and_then(|s| s.codex_home.clone()).map(PathBuf::from);
            if let Some(c) = &codex_home {
                dirs.push(c);
            }
            isolation::prepare_dirs_for_uid(&dirs, uid, self.cfg.isolation.run_as.shared_gid, &self.cfg.allow_uids)
                .map_err(|e| RpcError::spawn_failed(ErrorReason::IsolationUnavailable, format!("Cannot prepare the directories for uid {uid}: {e}")))?;
        }
        let session = Session::new(id.clone(), dir.clone(), info, private);

        if let Err(e) = self.start_egress(&session) {
            let _ = std::fs::remove_dir_all(&dir);
            let _ = std::fs::remove_dir_all(self.paths.session_run_dir(&id));
            return Err(e);
        }
        let result = match kind {
            SessionKind::Agent => {
                let prompt = p.agent.as_ref().and_then(|a| a.prompt.clone()).filter(|t| !t.is_empty());
                let attachments = p.agent.as_ref().and_then(|a| a.attachments.clone()).unwrap_or_default();
                match agent::create(self.clone(), session.clone(), true).await {
                    Ok(handle) => {
                        self.agents.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), handle.clone());
                        self.register(&session);
                        let snap = {
                            let mut st = session.lock();
                            st.info.lifecycle = Lifecycle::Running;
                            let snap = st.info.clone();
                            self.emit(&session, &mut st, "session.created", json!({"session": snap}));
                            for text in &notices {
                                self.emit(&session, &mut st, "agent.event", json!({"turn": 0, "event": AgentEvent::Thinking { text: text.clone() }}));
                            }
                            if plan.sandbox_unavailable && notices.is_empty() {
                                let wanted = p.isolation.as_ref().and_then(|i| i.sandbox).or(self.cfg.isolation.sandbox).unwrap_or_default();
                                let name = if wanted == crate::types::SandboxMode::Seatbelt { "Seatbelt" } else { "bwrap" };
                                self.emit(
                                    &session,
                                    &mut st,
                                    "agent.event",
                                    json!({"turn": 0, "event": AgentEvent::Thinking { text: format!("Sandbox unavailable: the session runs without {name}.") }}),
                                );
                            }
                            if plan.codex_own_sandbox {
                                self.emit(
                                    &session,
                                    &mut st,
                                    "agent.event",
                                    json!({"turn": 0, "event": AgentEvent::Thinking { text: "Sandbox: Codex runs its commands in its own Seatbelt sandbox (macOS cannot nest a second one), so the Hive5 Seatbelt profile is not applied: writes stay in the workspace, reads outside it are not confined.".into() }}),
                                );
                            }
                            if plan.cgroup_unavailable {
                                let why = self.caps.cgroup.reason.clone().unwrap_or_else(|| "not available for this session".into());
                                self.emit(
                                    &session,
                                    &mut st,
                                    "agent.event",
                                    json!({"turn": 0, "event": AgentEvent::Thinking { text: format!("Cgroup limits unavailable ({why}): the session runs with rlimits only.") }}),
                                );
                            }
                            session.persist_locked(&st);
                            st.info.clone()
                        };
                        if let Some(text) = prompt {
                            handle.start_turn(text, "start", attachments).await?;
                            Ok((session.snapshot(), true))
                        } else {
                            Ok((snap, true))
                        }
                    }
                    Err(e) => Err(e),
                }
            }
            SessionKind::Terminal => match terminal::spawn(self.clone(), session.clone()) {
                Ok(t) => {
                    self.terminals.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), t);
                    self.register(&session);
                    let mut st = session.lock();
                    st.info.lifecycle = Lifecycle::Running;
                    let snap = st.info.clone();
                    self.emit(&session, &mut st, "session.created", json!({"session": snap}));
                    session.persist_locked(&st);
                    Ok((st.info.clone(), true))
                }
                Err(e) => Err(e),
            },
        };
        if result.is_err() && !self.sessions.lock().unwrap_or_else(|e| e.into_inner()).contains_key(&id) {
            self.stop_egress(&id);
            let _ = std::fs::remove_dir_all(&dir);
            let _ = std::fs::remove_dir_all(self.paths.session_run_dir(&id));
        }
        result
    }

    /// Start the session's egress proxy when its plan asks for one (§9.7) and point the session's
    /// proxy variables at it (replacing a proxy of an earlier daemon run). Refused connections
    /// become `agent.event {thinking}` notices on agent sessions (host and port only).
    fn start_egress(self: &Arc<Self>, s: &Arc<Session>) -> RpcResult<()> {
        let (allow, uid, sandboxed, mcp_origins, bridge_port) = {
            let st = s.lock();
            let plan = &st.private.plan;
            (plan.egress.clone(), plan.uid, plan.bwrap.is_some(), plan.mcp_origins.clone(), isolation::sandbox_proxy_port(plan))
        };
        let Some(allow) = allow else { return Ok(()) };
        let unavailable = |m: String| RpcError::spawn_failed(ErrorReason::IsolationUnavailable, format!("Cannot start the egress proxy: {m}"));
        let allow = crate::egress::Allowlist::parse(&allow).map_err(unavailable)?;
        #[cfg(unix)]
        let socket = Some(crate::permission::session_socket_path(self, s, "egress.sock", "egress.sock"));
        #[cfg(not(unix))]
        let socket: Option<PathBuf> = None;
        let daemon = Arc::downgrade(self);
        let session = Arc::downgrade(s);
        let on_block: crate::egress::OnBlock = Arc::new(move |b: &crate::egress::Blocked| {
            let (Some(d), Some(s)) = (daemon.upgrade(), session.upgrade()) else { return };
            let mut st = s.lock();
            if st.info.kind != SessionKind::Agent {
                return;
            }
            let turn = st.info.agent.as_ref().map_or(0, |a| a.turns);
            d.emit(&s, &mut st, "agent.event", json!({"turn": turn, "event": AgentEvent::Thinking { text: b.message() }}));
        });
        // a bwrap session has its own network namespace (§9.8): it reaches the proxy only through
        // the unix socket, bind-mounted and bridged to SANDBOX_PROXY_PORT inside the sandbox.
        // Without bwrap the session shares the host network and HTTP(S)_PROXY needs a host:port:
        // the loopback listener.
        let tcp = !(sandboxed && cfg!(target_os = "linux"));
        let policy = crate::egress::ProxyPolicy::new(allow).with_mcp_origins(mcp_origins);
        let proxy =
            crate::egress::EgressProxy::start(policy, tcp, socket.as_deref().map(|p| (p, uid)), &s.id, on_block).map_err(|e| unavailable(e.to_string()))?;
        let env = match proxy.tcp_addr() {
            Some(addr) => crate::egress::proxy_env(addr),
            None => crate::egress::proxy_env(std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, bridge_port))),
        };
        {
            let mut st = s.lock();
            for (k, v) in env {
                st.private.env.insert(k.to_string(), v);
            }
            st.info.isolation.env_keys = st.private.env.keys().cloned().collect();
            s.persist_locked(&st);
        }
        self.egress.lock().unwrap_or_else(|e| e.into_inner()).insert(s.id.clone(), proxy);
        Ok(())
    }

    /// The helpers a bwrap session is wrapped in (§9.8): the seccomp filter of `profile` and, for
    /// a `proxy` session whose egress proxy runs, the bridge to its unix socket. A proxy session
    /// without a running proxy gets no bridge: it then has no network at all (fails closed).
    /// Seatbelt (§9.10) takes the proxy's loopback port instead (none: no network either) and the
    /// state dir, which the profile keeps unreadable.
    pub fn sandbox_helpers(&self, id: &str, profile: crate::seccomp::Profile) -> crate::sandbox::Helpers {
        let (egress_socket, egress_port) = match self.egress.lock().unwrap_or_else(|e| e.into_inner()).get(id) {
            Some(p) => (p.socket_path().map(Path::to_path_buf), p.tcp_addr().map(|a| a.port())),
            None => (None, None),
        };
        crate::sandbox::Helpers {
            exe: Some(self.self_exe.clone()),
            egress_socket,
            seccomp: self.caps.seccomp.then_some(profile),
            egress_port,
            state_dir: Some(self.paths.state.clone()),
            keychain: false,
        }
    }

    fn stop_egress(&self, id: &str) {
        let proxy = self.egress.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        drop(proxy);
    }

    /// The CLI rewrites `.credentials.json` with mode 0600 when it refreshes a token: hand the
    /// session's Claude config dir over again after every turn, so the shared group (hive-server,
    /// which reads the login state and the limits) keeps read access (§9.3).
    pub fn refresh_config_dir(&self, s: &Session) {
        #[cfg(unix)]
        {
            let (uid, dir) = {
                let st = s.lock();
                (st.private.plan.uid, st.private.agent_spec.as_ref().and_then(|a| a.claude_config_dir.clone()))
            };
            if let (Some(uid), Some(dir), Some(_)) = (uid, dir, self.cfg.isolation.run_as.shared_gid) {
                if let Err(e) = isolation::prepare_dirs_for_uid(&[Path::new(&dir)], uid, self.cfg.isolation.run_as.shared_gid, &self.cfg.allow_uids) {
                    tracing::warn!(session = %s.id, error = %e, "refreshing the config dir permissions failed");
                }
            }
        }
        #[cfg(not(unix))]
        let _ = s;
    }

    /// Directory with the files a session's process reads (mcp.json, prompt file) and its
    /// permission socket: `srun/<id>` for run-as sessions, the session dir otherwise.
    pub fn exchange_dir(&self, s: &Session) -> PathBuf {
        if s.lock().private.plan.uid.is_some() {
            self.paths.session_run_dir(&s.id)
        } else {
            s.dir.clone()
        }
    }

    /// `srun/<id>`: owner root, group = the session uid's private group, mode 0750: the uid can
    /// read and connect inside but never replace anything.
    #[cfg(unix)]
    pub fn prepare_exchange_dir(&self, id: &str, uid: u32) -> std::io::Result<PathBuf> {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt};
        let root = self.paths.session_runs();
        std::fs::create_dir_all(&root)?;
        store::set_mode(&root, 0o711)?;
        let dir = self.paths.session_run_dir(id);
        match std::fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
        let meta = std::fs::symlink_metadata(&dir)?;
        if !meta.file_type().is_dir() || meta.uid() != nix::unistd::geteuid().as_raw() {
            return Err(std::io::Error::other(format!("{} is not a daemon directory", dir.display())));
        }
        nix::unistd::chown(&dir, None, Some(nix::unistd::Gid::from_raw(uid))).map_err(std::io::Error::from)?;
        store::set_mode(&dir, 0o750)?;
        Ok(dir)
    }

    // ---- simple methods ----------------------------------------------------------------------

    pub fn list(&self, kind: Option<SessionKind>, labels: Option<&Labels>, status: Option<&[SessionStatus]>, include_exited: bool) -> Vec<CoreSession> {
        let mut out: Vec<CoreSession> = self
            .all_sessions()
            .iter()
            .map(|s| s.snapshot())
            .filter(|s| kind.is_none_or(|k| s.kind == k))
            .filter(|s| labels.is_none_or(|l| labels_match(&s.labels, l)))
            .filter(|s| status.is_none_or(|st| st.is_empty() || st.contains(&s.status)))
            .filter(|s| include_exited || s.lifecycle != Lifecycle::Exited)
            .collect();
        out.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)));
        out
    }

    pub fn ack(&self, id: &str) -> RpcResult<CoreSession> {
        let s = self.get(id)?;
        let mut st = s.lock();
        if matches!(st.info.status, SessionStatus::Done | SessionStatus::Error) {
            self.set_status(&s, &mut st, SessionStatus::Idle, None);
            s.persist_locked(&st);
        }
        Ok(st.info.clone())
    }

    pub fn update(&self, id: &str, name: Option<Option<String>>, labels: Option<BTreeMap<String, Option<String>>>) -> RpcResult<CoreSession> {
        let s = self.get(id)?;
        let mut st = s.lock();
        if let Some(n) = name {
            st.info.name = n;
        }
        for (k, v) in labels.unwrap_or_default() {
            match v {
                Some(v) => {
                    st.info.labels.insert(k, v);
                }
                None => {
                    st.info.labels.remove(&k);
                }
            }
        }
        st.info.updated_at = now_iso();
        self.bus.set_labels(&s.id, &st.info.labels);
        let snap = st.info.clone();
        self.emit(&s, &mut st, "session.updated", json!({"session": snap}));
        s.persist_locked(&st);
        Ok(st.info.clone())
    }

    pub async fn send(&self, p: SessionSendParams) -> RpcResult<(CoreSession, Option<u32>, bool)> {
        let s = self.get(&p.session_id)?;
        let (kind, lifecycle) = {
            let st = s.lock();
            (st.info.kind, st.info.lifecycle)
        };
        if lifecycle == Lifecycle::Exited {
            return Err(RpcError::invalid_state(ErrorReason::SessionExited, "The session has exited"));
        }
        match kind {
            SessionKind::Terminal => {
                let t = self.terminal(&s.id).ok_or_else(|| RpcError::invalid_state(ErrorReason::SessionExited, "The terminal has exited"))?;
                let mut data = p.text.clone().into_bytes();
                if p.enter == Some(true) {
                    data.push(b'\r');
                }
                t.write(&data)?;
                Ok((s.snapshot(), None, false))
            }
            SessionKind::Agent => {
                let h = self.agent_handle(&s.id).ok_or_else(|| RpcError::invalid_state(ErrorReason::SessionExited, "The session has exited"))?;
                let (turn, queued) = h.send(p.text, p.mode.unwrap_or_default(), p.attachments.unwrap_or_default()).await?;
                Ok((s.snapshot(), turn, queued))
            }
        }
    }

    pub async fn interrupt(&self, id: &str, reason: Option<String>) -> RpcResult<CoreSession> {
        let s = self.get(id)?;
        if let Some(h) = self.agent_handle(id) {
            h.interrupt(reason).await;
        } else if let Some(t) = self.terminal(id) {
            let _ = t.write(b"\x03");
        }
        Ok(s.snapshot())
    }

    pub async fn kill(&self, id: &str, signal: Option<String>, remove: bool) -> RpcResult<Option<CoreSession>> {
        let s = self.get(id)?;
        let sig = match signal.as_deref() {
            None | Some("TERM") => "TERM",
            Some("KILL") => "KILL",
            Some(other) => return Err(RpcError::invalid_params(format!("Unknown signal {other}"))),
        };
        if let Some(h) = self.agent_handle(id) {
            h.kill(sig).await;
        } else if let Some(t) = self.terminal(id) {
            t.kill(sig, "killed").await;
        }
        {
            // sessions loaded after a restart have no runtime; mark them exited directly
            let mut st = s.lock();
            if st.info.lifecycle != Lifecycle::Exited {
                self.cancel_approvals(&s, &mut st, "Session ended");
                self.set_lifecycle(&s, &mut st, Lifecycle::Exited);
                st.info.ended_at = Some(now_iso());
                self.emit(&s, &mut st, "session.exited", json!({"exitCode": null, "signal": sig, "reason": "killed"}));
                if matches!(st.info.status, SessionStatus::Working | SessionStatus::Blocked) {
                    self.set_status(&s, &mut st, SessionStatus::Idle, Some("killed".into()));
                }
                s.persist_locked(&st);
            }
        }
        s.detach_all(DetachReason::Exited);
        self.forget_agent(id);
        if remove {
            self.remove_session(&s);
            return Ok(None);
        }
        self.bus.close_session_file(id);
        Ok(Some(s.snapshot()))
    }

    fn remove_session(&self, s: &Arc<Session>) {
        self.stop_egress(&s.id);
        {
            let mut st = s.lock();
            self.emit(s, &mut st, "session.removed", json!({}));
        }
        s.detach_all(DetachReason::Removed);
        self.caps.cgroup.release(&s.id);
        self.unregister(&s.id);
        self.bus.forget_session(&s.id);
        if let Err(e) = std::fs::remove_dir_all(&s.dir) {
            tracing::warn!(session = %s.id, error = %e, "removing session dir failed");
        }
        let _ = std::fs::remove_dir_all(self.paths.session_run_dir(&s.id));
    }

    pub fn approve(&self, p: ApproveParams) -> RpcResult<CoreSession> {
        let s = self.get(&p.session_id)?;
        let mut st = s.lock();
        let Some(pending) = st.pending.remove(&p.request_id) else {
            if st.private.decided.contains(&p.request_id) {
                return Err(RpcError::invalid_state(ErrorReason::AlreadyDecided, "This request has already been decided"));
            }
            return Err(RpcError::not_found(ErrorReason::ApprovalNotFound, "No such approval request"));
        };
        let (decision, answer) = match p.decision.as_str() {
            "allow" => ("allow", ApprovalAnswer::Allow { updated_input: p.updated_input.clone() }),
            _ => ("deny", ApprovalAnswer::Deny { message: p.message.clone().filter(|m| !m.is_empty()).unwrap_or_else(|| "Denied by the user".into()) }),
        };
        self.emit(&s, &mut st, "approval.resolved", json!({"requestId": p.request_id, "decision": decision, "message": p.message, "decidedBy": p.decided_by}));
        remember_decided(&mut st.private, &p.request_id);
        st.refresh_pending();
        if st.pending.is_empty() && st.info.status == SessionStatus::Blocked {
            let working = st.info.agent.as_ref().is_some_and(|a| a.turn_in_progress);
            self.set_status(&s, &mut st, if working { SessionStatus::Working } else { SessionStatus::Idle }, None);
        } else if let Some(next) = st.info.pending_approvals.first().map(|a| a.title.clone()) {
            self.set_status(&s, &mut st, SessionStatus::Blocked, Some(next));
        }
        s.persist_locked(&st);
        let _ = pending.tx.send(answer);
        Ok(st.info.clone())
    }

    /// A `permission.request` from the session's permission socket (§6.4). Waits for a human
    /// in `ask_first`.
    pub async fn permission_request(&self, session_id: &str, tool: String, input: Value, tool_use_id: Option<String>) -> ApprovalAnswer {
        let Ok(s) = self.get(session_id) else {
            return ApprovalAnswer::Deny { message: "The session does not exist".into() };
        };
        let rx = {
            let mut st = s.lock();
            let (mode, extra) = match (&st.info.agent, &st.private.agent_spec) {
                (Some(a), Some(spec)) => (a.permission_mode, spec.allowed_tools.clone().unwrap_or_default()),
                _ => return ApprovalAnswer::Deny { message: "This is not an agent session".into() },
            };
            match policy::decide(mode, &tool, &extra) {
                Decision::Allow => return ApprovalAnswer::Allow { updated_input: None },
                Decision::Deny if mode == PermissionMode::ReadOnly => return ApprovalAnswer::Deny { message: "Read-only mode".into() },
                Decision::Deny => return ApprovalAnswer::Deny { message: "Tool not available in Hive5".into() },
                Decision::Ask => {}
            }
            if !st.info.agent.as_ref().is_some_and(|a| a.turn_in_progress) {
                return ApprovalAnswer::Deny { message: "Turn interrupted".into() };
            }
            let approval = CoreApproval {
                request_id: short_id("ap_"),
                session_id: s.id.clone(),
                tool: tool.clone(),
                title: policy::describe_tool_call(&tool, &input),
                detail: Some(policy::approval_detail(&input)),
                input,
                tool_use_id,
                created_at: now_iso(),
            };
            let (tx, rx) = oneshot::channel();
            st.pending.insert(approval.request_id.clone(), PendingApproval { approval: approval.clone(), tx });
            st.refresh_pending();
            self.emit(&s, &mut st, "approval.requested", json!({"approval": approval}));
            self.set_status(&s, &mut st, SessionStatus::Blocked, Some(approval.title.clone()));
            s.persist_locked(&st);
            rx
        };
        rx.await.unwrap_or(ApprovalAnswer::Deny { message: "Turn interrupted".into() })
    }

    pub fn read(&self, p: ReadParams) -> RpcResult<Value> {
        let s = self.get(&p.session_id)?;
        let format = p.format.as_deref().unwrap_or("events");
        match format {
            "screen" => {
                let t = self.terminal(&s.id);
                let screen = match t {
                    Some(t) => t.screen(p.scrollback_lines.unwrap_or(0)),
                    None => {
                        let st = s.lock();
                        let Some(ti) = &st.info.terminal else {
                            return Err(RpcError::invalid_state(ErrorReason::NotTerminal, "Only terminal sessions have a screen"));
                        };
                        terminal::saved_screen(&s.dir, ti)
                    }
                };
                Ok(json!({"format": "screen", "screen": screen}))
            }
            "transcript" => {
                let events = read_session_events(&s.dir, 0, usize::MAX).0;
                Ok(json!({"format": "transcript", "text": transcript(&events)}))
            }
            "events" => {
                let from = p.from_seq.unwrap_or(0);
                let limit = p.limit.unwrap_or(500).clamp(1, 5000) as usize;
                let (events, more) = read_session_events(&s.dir, from, limit);
                let next = events.last().map(|e| e.seq).unwrap_or(from);
                Ok(json!({"format": "events", "events": events, "nextSeq": next, "more": more}))
            }
            other => Err(RpcError::invalid_params(format!("Unknown format {other}"))),
        }
    }

    pub fn attach(&self, conn: &Arc<ConnHandle>, id: &str, mode: AttachMode, force: bool) -> RpcResult<Value> {
        let s = self.get(id)?;
        let attachment_id = short_id("a_");
        let terminal = self.terminal(id);
        if mode == AttachMode::Control {
            if let Some(_t) = &terminal {
                let mut st = s.lock();
                let current = st.info.terminal.as_ref().and_then(|t| t.controller.clone());
                if let Some(cur) = current.as_deref().filter(|c| *c != conn.id) {
                    if !force {
                        return Err(RpcError::invalid_state(ErrorReason::NotController, "Another client controls the terminal (use force)"));
                    }
                    let cur = cur.to_string();
                    drop(st);
                    self.take_over(&s, &cur);
                    st = s.lock();
                }
                if let Some(t) = st.info.terminal.as_mut() {
                    t.controller = Some(conn.id.clone());
                }
                let cid = conn.id.clone();
                self.emit(&s, &mut st, "terminal.control", json!({"controller": cid}));
            }
        }
        let screen = match &terminal {
            Some(t) => Some(t.attach_snapshot(|| {
                conn.attachments.lock().unwrap_or_else(|e| e.into_inner()).insert(attachment_id.clone(), AttachmentInfo { session_id: id.to_string(), mode });
                s.add_attachment(attachment_id.clone(), conn, mode);
            })),
            None => {
                conn.attachments.lock().unwrap_or_else(|e| e.into_inner()).insert(attachment_id.clone(), AttachmentInfo { session_id: id.to_string(), mode });
                s.add_attachment(attachment_id.clone(), conn, mode);
                let st = s.lock();
                st.info.terminal.as_ref().map(|ti| terminal::saved_screen(&s.dir, ti))
            }
        };
        Ok(json!({"attachmentId": attachment_id, "session": s.snapshot(), "screen": screen}))
    }

    fn take_over(&self, s: &Arc<Session>, previous_conn: &str) {
        let list = s.live_attachments();
        for (aid, c, m) in list {
            if c.id == previous_conn && m == AttachMode::Control {
                s.remove_attachment(&aid);
                c.attachments.lock().unwrap_or_else(|e| e.into_inner()).remove(&aid);
                c.notify("session.detached", json!({"attachmentId": aid, "sessionId": s.id, "reason": DetachReason::TakenOver}));
            }
        }
    }

    pub fn detach(&self, conn: &ConnHandle, attachment_id: &str) -> RpcResult<()> {
        let info = conn.attachments.lock().unwrap_or_else(|e| e.into_inner()).remove(attachment_id);
        let Some(info) = info else {
            return Err(RpcError::not_found(ErrorReason::AttachmentNotFound, "No such attachment"));
        };
        if let Ok(s) = self.get(&info.session_id) {
            s.remove_attachment(attachment_id);
            if info.mode == AttachMode::Control {
                self.release_control(&s, &conn.id);
            }
        }
        Ok(())
    }

    fn release_control(&self, s: &Session, conn_id: &str) {
        let mut st = s.lock();
        let is_ctrl = st.info.terminal.as_ref().and_then(|t| t.controller.as_deref()) == Some(conn_id);
        if is_ctrl {
            if let Some(t) = st.info.terminal.as_mut() {
                t.controller = None;
            }
            self.emit(s, &mut st, "terminal.control", json!({"controller": null}));
        }
    }

    /// Connection closed: drop its subscriptions and attachments (releasing terminal control).
    pub fn connection_closed(&self, conn: &ConnHandle) {
        self.bus.drop_conn(&conn.id);
        self.herdr_live.close_owner(&conn.id);
        let atts: Vec<(String, AttachmentInfo)> = conn.attachments.lock().unwrap_or_else(|e| e.into_inner()).drain().collect();
        for (aid, info) in atts {
            if let Ok(s) = self.get(&info.session_id) {
                s.remove_attachment(&aid);
                if info.mode == AttachMode::Control {
                    self.release_control(&s, &conn.id);
                }
            }
        }
    }

    fn check_controller(&self, s: &Session, conn_id: Option<&str>) -> RpcResult<()> {
        let st = s.lock();
        let Some(t) = &st.info.terminal else {
            return Err(RpcError::invalid_state(ErrorReason::NotTerminal, "This is not a terminal session"));
        };
        if st.info.lifecycle == Lifecycle::Exited {
            return Err(RpcError::invalid_state(ErrorReason::SessionExited, "The terminal has exited"));
        }
        if let (Some(ctrl), Some(me)) = (t.controller.as_deref(), conn_id) {
            if ctrl != me {
                return Err(RpcError::invalid_state(ErrorReason::NotController, "Another client controls the terminal"));
            }
        }
        Ok(())
    }

    pub fn terminal_input(&self, conn_id: Option<&str>, id: &str, data: Vec<u8>) -> RpcResult<()> {
        let s = self.get(id)?;
        self.check_controller(&s, conn_id)?;
        let t = self.terminal(id).ok_or_else(|| RpcError::invalid_state(ErrorReason::SessionExited, "The terminal has exited"))?;
        t.write(&data)
    }

    pub fn terminal_resize(&self, conn_id: Option<&str>, id: &str, cols: u16, rows: u16) -> RpcResult<()> {
        let s = self.get(id)?;
        self.check_controller(&s, conn_id)?;
        if !(2..=1000).contains(&cols) || !(2..=500).contains(&rows) {
            return Err(RpcError::invalid_params("Invalid terminal size"));
        }
        let t = self.terminal(id).ok_or_else(|| RpcError::invalid_state(ErrorReason::SessionExited, "The terminal has exited"))?;
        t.resize(cols, rows)?;
        let mut st = s.lock();
        if let Some(ti) = st.info.terminal.as_mut() {
            ti.cols = cols;
            ti.rows = rows;
        }
        st.info.updated_at = now_iso();
        s.persist_locked(&st);
        Ok(())
    }

    pub fn daemon_info(&self) -> Value {
        let all: Vec<CoreSession> = self.all_sessions().iter().map(|s| s.snapshot()).filter(|s| s.lifecycle != Lifecycle::Exited).collect();
        let runner = self.runner_info();
        let count = |status: SessionStatus| all.iter().filter(|s| s.status == status).count() as u64;
        let info = DaemonInfo {
            version: VERSION.to_string(),
            protocol: PROTOCOL_VERSION,
            pid: std::process::id(),
            started_at: self.started_at.clone(),
            state_dir: self.paths.state.display().to_string(),
            socket: self.paths.socket.display().to_string(),
            sessions: SessionsCounts { total: all.len() as u64, working: count(SessionStatus::Working), blocked: count(SessionStatus::Blocked) },
            runner: (runner.state != "disabled").then_some(runner),
            isolation: IsolationInfo {
                run_as: self.cfg.isolation.run_as.enabled && self.caps.root,
                sandbox: if self.caps.bwrap.is_some() {
                    SandboxKind::Bwrap
                } else if self.caps.seatbelt.is_some() {
                    SandboxKind::Seatbelt
                } else {
                    SandboxKind::None
                },
                cgroup: self.caps.cgroup.kind(),
                cgroup_reason: self.caps.cgroup.reason.clone().filter(|_| self.caps.cgroup.expected()),
            },
        };
        serde_json::to_value(info).unwrap_or(Value::Null)
    }

    /// Re-read the herdr opt-in (`runner.json` from the server, `config.json` locally).
    pub fn refresh_herdr_settings(&self) {
        self.herdr.set_settings(crate::herdr::effective_settings(&self.paths, &self.cfg));
        if !self.herdr.settings().import {
            // the owner switched the import off: no live view or typing outlives it
            self.herdr_live.close_source("herdr:");
        }
    }

    /// Re-read the Orca opt-in (`runner.json` from the server, `config.json` locally).
    pub fn refresh_orca_settings(&self) {
        self.orca.set_settings(crate::workspace::orca::effective_settings(&self.paths, &self.cfg));
        if !self.orca.settings().import {
            // as for herdr: no live view of, or typing into, an Orca terminal outlives the import
            self.herdr_live.close_source("orca:");
        }
    }

    /// Re-read the Rex opt-in (`runner.json` from the server, `config.json` locally).
    pub fn refresh_rex_settings(&self) {
        self.rex.set_settings(crate::workspace::rex::effective_settings(&self.paths, &self.cfg));
        if !self.rex.settings().import {
            // no live view of, or typing into, a Rex block outlives the import (D38)
            self.herdr_live.close_source("rex:");
        }
    }

    pub fn runner_info(&self) -> CoreRunnerInfo {
        match self.runner.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            Some(r) => r.info(),
            None => crate::runner::RunnerHandle::info_from_disk(&self.paths),
        }
    }

    /// `providers.report`: the running runner connection sends `device.providers` now; false when
    /// no runner task is running (nothing to report to).
    pub fn report_providers(&self) -> bool {
        match self.runner.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            Some(r) => {
                r.report_providers();
                true
            }
            None => false,
        }
    }

    pub fn features(&self) -> Vec<&'static str> {
        // `codex`: agent sessions with `agent.provider = "codex"` (PLQ-427)
        let mut f = vec!["agent", "terminal", "approvals", "replay", "runner", "herdr", "codex"];
        if self.cfg.isolation.run_as.enabled && self.caps.root {
            f.push("run_as");
        }
        if self.caps.bwrap.is_some() {
            f.push("bwrap");
        }
        // `sandbox: seatbelt` works here (macOS, §9.10, PLQ-553)
        if self.caps.seatbelt.is_some() {
            f.push("seatbelt");
        }
        // bwrap sessions get the seccomp filter (§9.8, PLQ-551)
        if self.caps.bwrap.is_some() && self.caps.seccomp {
            f.push("seccomp");
        }
        if self.caps.cgroup.kind() != crate::types::CgroupKind::None {
            f.push("cgroup");
        }
        f
    }

    // ---- startup recovery & retention --------------------------------------------------------

    /// Load persisted sessions after a (re)start (§8.3).
    pub async fn load_sessions(self: &Arc<Self>) {
        let Ok(entries) = std::fs::read_dir(self.paths.sessions()) else { return };
        let mut recover: Vec<(Arc<Session>, String)> = Vec::new();
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            #[cfg(unix)]
            if self.caps.root {
                // dirs of older versions were handed to the session uid; take them back first
                let _ = nix::unistd::chown(&dir, Some(nix::unistd::Uid::from_raw(0)), Some(nix::unistd::Gid::from_raw(0)));
                let _ = store::set_mode(&dir, 0o700);
            }
            let file = session::load_session_file(&dir).or_else(|| reconstruct_from_events(&dir));
            let Some(SessionFile { session: info, mut private }) = file else { continue };
            // never trust the persisted plan / env: derive them from the start options + config
            let roots = self.workspace_roots();
            let kind = info.kind;
            #[cfg(unix)]
            let lifecycle = info.lifecycle;
            private.env.retain(|k, _| !isolation::is_denied_env(k));
            let codex = private.agent_spec.as_ref().and_then(|a| a.provider.as_deref()) == Some(agent::PROVIDER_CODEX);
            let planned = isolation::plan(&self.caps, &self.cfg, private.isolation.as_ref(), &roots, kind == SessionKind::Agent, |k| self.uids.uid_for(k))
                .and_then(|mut plan| {
                    if codex {
                        plan.exempt_codex_from_seatbelt(&self.cfg, private.isolation.as_ref())?;
                    }
                    Ok(plan)
                });
            match planned {
                Ok(plan) => {
                    if let Some(uid) = plan.uid {
                        private.env.insert("HOME".into(), self.paths.homes().join(uid.to_string()).to_string_lossy().into_owned());
                        #[cfg(unix)]
                        if lifecycle != Lifecycle::Exited {
                            if let Err(e) = self.prepare_exchange_dir(&info.id, uid) {
                                tracing::warn!(session = %info.id, error = %e, "exchange dir could not be prepared");
                            }
                        }
                    }
                    private.plan = plan;
                }
                Err(e) => {
                    tracing::warn!(session = %info.id, error = %e.message, "isolation of a persisted session is not available any more");
                    private.plan = isolation::Plan { uid: None, ..Default::default() };
                    private.agent_spec = None;
                }
            }
            let s = Session::new(info.id.clone(), dir.clone(), info, private);
            self.bus.set_labels(&s.id, &s.lock().info.labels);
            self.register(&s);
            let kind = s.lock().info.kind;
            match kind {
                SessionKind::Terminal => {
                    let mut st = s.lock();
                    if st.info.lifecycle != Lifecycle::Exited {
                        self.set_lifecycle(&s, &mut st, Lifecycle::Exited);
                        st.info.ended_at = Some(now_iso());
                        if let Some(t) = st.info.terminal.as_mut() {
                            t.controller = None;
                        }
                        self.emit(&s, &mut st, "session.exited", json!({"exitCode": null, "signal": null, "reason": "daemon_restart"}));
                        self.set_status(&s, &mut st, SessionStatus::Error, Some("daemon_restart".into()));
                        s.persist_locked(&st);
                    }
                }
                SessionKind::Agent => {
                    let recovery = {
                        let mut st = s.lock();
                        if st.info.lifecycle == Lifecycle::Exited {
                            None
                        } else {
                            if let Some(pid) = st.info.pid {
                                agent::kill_stale_process(pid);
                            }
                            if matches!(st.info.lifecycle, Lifecycle::Running | Lifecycle::Starting) {
                                self.set_lifecycle(&s, &mut st, Lifecycle::Suspended);
                            }
                            // approvals of the lost process are gone
                            let stale: Vec<CoreApproval> = std::mem::take(&mut st.info.pending_approvals);
                            for a in stale {
                                self.emit(&s, &mut st, "approval.resolved", json!({"requestId": a.request_id, "decision": "cancelled", "message": "Interrupted by a hive5-core restart", "decidedBy": null}));
                                remember_decided(&mut st.private, &a.request_id);
                            }
                            let in_progress = st.info.agent.as_ref().is_some_and(|a| a.turn_in_progress);
                            let mut recovery = None;
                            if in_progress {
                                let (turn, csid) = st.info.agent.as_ref().map(|a| (a.turns, a.claude_session_id.clone())).unwrap_or((0, None));
                                let msg = "Interrupted by a hive5-core restart";
                                if let Some(a) = st.info.agent.as_mut() {
                                    a.turn_in_progress = false;
                                    a.last_error = Some(msg.into());
                                    a.last_result = None;
                                }
                                st.private.current_input = None;
                                self.emit(
                                    &s,
                                    &mut st,
                                    "agent.turn.finished",
                                    json!({"turn": turn, "status": "interrupted", "result": null, "error": msg, "usage": null, "claudeSessionId": csid}),
                                );
                                recovery = st.private.agent_spec.as_ref().and_then(|sp| sp.recovery_prompt.clone()).filter(|r| !r.is_empty());
                                if recovery.is_none() {
                                    self.set_status(&s, &mut st, SessionStatus::Error, Some(msg.into()));
                                }
                            } else if st.info.status == SessionStatus::Working || st.info.status == SessionStatus::Blocked {
                                self.set_status(&s, &mut st, SessionStatus::Idle, None);
                            }
                            s.persist_locked(&st);
                            Some(recovery)
                        }
                    };
                    if let Some(recovery) = recovery {
                        if let Err(e) = self.start_egress(&s) {
                            // the persisted proxy variables point at the old, closed port: the
                            // session's requests fail instead of going out directly
                            tracing::warn!(session = %s.id, error = %e, "egress proxy could not be restarted");
                        }
                        match agent::create(self.clone(), s.clone(), false).await {
                            Ok(h) => {
                                self.agents.lock().unwrap_or_else(|e| e.into_inner()).insert(s.id.clone(), h);
                                if let Some(text) = recovery {
                                    recover.push((s.clone(), text));
                                }
                            }
                            Err(e) => tracing::warn!(session = %s.id, error = %e, "agent runtime could not be restored"),
                        }
                    }
                }
            }
        }
        for (s, text) in recover {
            if let Some(h) = self.agent_handle(&s.id) {
                if let Err(e) = h.start_turn(text, "recovery", vec![]).await {
                    tracing::warn!(session = %s.id, error = %e, "recovery turn failed");
                }
            }
        }
        self.retention();
    }

    /// Remove old exited sessions, exit long-suspended agents (§8.2).
    pub fn retention(&self) {
        let now = time::OffsetDateTime::now_utc();
        let retention = time::Duration::days(self.cfg.session_retention_days as i64);
        let suspended_max = time::Duration::days(self.cfg.suspended_retention_days as i64);
        for s in self.all_sessions() {
            let (lifecycle, ended, updated) = {
                let st = s.lock();
                (st.info.lifecycle, st.info.ended_at.clone(), st.info.updated_at.clone())
            };
            match lifecycle {
                Lifecycle::Exited => {
                    if ended.as_deref().and_then(parse_iso).is_some_and(|t| now - t > retention) {
                        self.remove_session(&s);
                    }
                }
                Lifecycle::Suspended if parse_iso(&updated).is_some_and(|t| now - t > suspended_max) => {
                    let mut st = s.lock();
                    self.set_lifecycle(&s, &mut st, Lifecycle::Exited);
                    st.info.ended_at = Some(now_iso());
                    self.emit(&s, &mut st, "session.exited", json!({"exitCode": null, "signal": null, "reason": "retention"}));
                    s.persist_locked(&st);
                    drop(st);
                    self.forget_agent(&s.id);
                }
                _ => {}
            }
        }
        self.bus.maintain();
    }

    // ---- shutdown ----------------------------------------------------------------------------

    /// Stop the daemon (§5 `server.stop`): optionally wait for running turns, then suspend agents
    /// and end terminals.
    pub async fn shutdown(&self, drain: bool, timeout: Duration, reason: &str) {
        if self.shutdown_tx.send_replace(true) {
            return; // already stopping
        }
        self.emit_server("server.stopping", json!({"reason": reason}));
        if drain {
            let deadline = tokio::time::Instant::now() + timeout;
            loop {
                let busy = self.all_sessions().iter().any(|s| s.lock().info.agent.as_ref().is_some_and(|a| a.turn_in_progress));
                if !busy || tokio::time::Instant::now() >= deadline {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
        if let Some(r) = self.runner.lock().unwrap_or_else(|e| e.into_inner()).take() {
            r.stop();
        }
        let agents: Vec<AgentHandle> = self.agents.lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
        futures_util::future::join_all(agents.iter().map(|h| h.suspend())).await;
        let terminals: Vec<Arc<Terminal>> = self.terminals.lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
        futures_util::future::join_all(terminals.iter().map(|t| t.kill("TERM", "daemon_restart"))).await;
        for s in self.all_sessions() {
            s.detach_all(DetachReason::Shutdown);
            s.persist();
        }
        self.bus.sync();
        self.closed_tx.send_replace(true);
    }
}

fn remember_decided(p: &mut PrivateState, id: &str) {
    p.decided.push(id.to_string());
    if p.decided.len() > 200 {
        let drop = p.decided.len() - 200;
        p.decided.drain(..drop);
    }
}

fn validate_mcp_servers(servers: Option<&BTreeMap<String, Value>>) -> RpcResult<()> {
    for (name, cfg) in servers.into_iter().flatten() {
        if name == policy::PERMISSION_SERVER {
            return Err(RpcError::invalid_params(format!("The MCP server name {name} is reserved")));
        }
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            return Err(RpcError::invalid_params(format!("Invalid MCP server name: {name}")));
        }
        let t = cfg.get("type").and_then(Value::as_str).unwrap_or("");
        let ok = match t {
            "http" | "sse" => cfg.get("url").and_then(Value::as_str).is_some_and(|u| u.starts_with("http://") || u.starts_with("https://")),
            "stdio" => cfg.get("command").and_then(Value::as_str).is_some_and(|c| !c.is_empty()),
            _ => false,
        };
        if !ok {
            return Err(RpcError::invalid_params(format!("Invalid configuration of MCP server {name}")));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApproveParams {
    pub session_id: String,
    pub request_id: String,
    pub decision: String,
    pub message: Option<String>,
    pub updated_input: Option<Value>,
    pub decided_by: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadParams {
    pub session_id: String,
    pub format: Option<String>,
    pub from_seq: Option<u64>,
    pub limit: Option<u64>,
    pub scrollback_lines: Option<usize>,
}

/// Page of a session's persisted events with seq > `from` (and whether more follow).
pub fn read_session_events(dir: &Path, from: u64, limit: usize) -> (Vec<CoreEvent>, bool) {
    let Ok(text) = std::fs::read_to_string(dir.join("events.ndjson")) else { return (vec![], false) };
    let mut out = Vec::new();
    let mut more = false;
    for line in text.lines() {
        let Ok(e) = serde_json::from_str::<CoreEvent>(line) else { continue };
        if e.seq <= from {
            continue;
        }
        if out.len() >= limit {
            more = true;
            break;
        }
        out.push(e);
    }
    (out, more)
}

/// Readable transcript of user / assistant / tool items.
pub fn transcript(events: &[CoreEvent]) -> String {
    let mut parts: Vec<String> = Vec::new();
    for e in events {
        match e.kind.as_str() {
            "agent.turn.started" => parts.push(format!("## User\n\n{}", e.data["input"].as_str().unwrap_or(""))),
            "agent.event" => {
                let ev = &e.data["event"];
                match ev["type"].as_str() {
                    Some("message") => parts.push(format!("## Claude\n\n{}", ev["text"].as_str().unwrap_or(""))),
                    Some("tool_use") => parts.push(format!("> tool {}: {}", ev["name"].as_str().unwrap_or(""), ev["input"])),
                    Some("tool_result") => {
                        let out = match &ev["output"] {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        };
                        let short = crate::util::truncate_chars(&out, 2000);
                        let label = if ev["isError"].as_bool() == Some(true) { "tool error" } else { "result" };
                        parts.push(format!("> {label}: {short}"));
                    }
                    Some("error") => parts.push(format!("> error: {}", ev["message"].as_str().unwrap_or(""))),
                    _ => {}
                }
            }
            "approval.requested" => parts.push(format!("> approval request: {}", e.data["approval"]["title"].as_str().unwrap_or(""))),
            "approval.resolved" => parts.push(format!("> decision: {}", e.data["decision"].as_str().unwrap_or(""))),
            _ => {}
        }
    }
    parts.join("\n\n")
}

/// Rebuild a session from its events when `session.json` is corrupt. Agents lose their private
/// spec (cannot be respawned) and are marked exited.
fn reconstruct_from_events(dir: &Path) -> Option<SessionFile> {
    let (events, _) = read_session_events(dir, 0, usize::MAX);
    let mut info: Option<CoreSession> = None;
    for e in &events {
        match e.kind.as_str() {
            "session.created" | "session.updated" => {
                if let Ok(s) = serde_json::from_value::<CoreSession>(e.data["session"].clone()) {
                    info = Some(s);
                }
            }
            "session.status" => {
                if let Some(i) = info.as_mut() {
                    if let Ok(st) = serde_json::from_value(e.data["status"].clone()) {
                        i.status = st;
                    }
                    if let Ok(lc) = serde_json::from_value(e.data["lifecycle"].clone()) {
                        i.lifecycle = lc;
                    }
                    i.status_reason = e.data["reason"].as_str().map(str::to_string);
                }
            }
            _ => {}
        }
        if let Some(i) = info.as_mut() {
            i.last_seq = e.seq;
            i.updated_at = e.ts.clone();
        }
    }
    let mut info = info?;
    if info.lifecycle != Lifecycle::Exited {
        info.lifecycle = Lifecycle::Exited;
        info.status = SessionStatus::Error;
        info.status_reason = Some("state_lost".into());
        info.ended_at = Some(now_iso());
    }
    info.pending_approvals.clear();
    if let Some(a) = info.agent.as_mut() {
        a.turn_in_progress = false;
    }
    tracing::warn!(session = %info.id, status = status_name(info.status), "session reconstructed from events.ndjson");
    Some(SessionFile { session: info, private: PrivateState::default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_server_validation() {
        let mut m = BTreeMap::new();
        m.insert("hive".to_string(), json!({"type":"http","url":"https://h/mcp/run","headers":{"Authorization":"Bearer x"}}));
        assert!(validate_mcp_servers(Some(&m)).is_ok());
        m.insert("hive5_core".to_string(), json!({"type":"stdio","command":"x"}));
        assert!(validate_mcp_servers(Some(&m)).is_err());
        let mut m = BTreeMap::new();
        m.insert("x".to_string(), json!({"type":"ftp"}));
        assert!(validate_mcp_servers(Some(&m)).is_err());
    }

    #[test]
    fn transcript_rendering() {
        let ev = |seq, kind: &str, data: Value| CoreEvent { seq, ts: "t".into(), session_id: Some("s".into()), kind: kind.into(), data };
        let t = transcript(&[
            ev(1, "agent.turn.started", json!({"turn":1,"input":"Hi","mode":"start"})),
            ev(2, "agent.event", json!({"turn":1,"event":{"type":"text_delta","text":"x"}})),
            ev(3, "agent.event", json!({"turn":1,"event":{"type":"tool_use","id":"t","name":"Bash","input":{"command":"ls"}}})),
            ev(4, "agent.event", json!({"turn":1,"event":{"type":"tool_result","id":"t","output":"a.txt","isError":false}})),
            ev(5, "agent.event", json!({"turn":1,"event":{"type":"message","text":"Done"}})),
        ]);
        assert_eq!(t, "## User\n\nHi\n\n> tool Bash: {\"command\":\"ls\"}\n\n> result: a.txt\n\n## Claude\n\nDone");
    }

    #[test]
    fn reconstructs_from_events() {
        let dir = tempfile::tempdir().unwrap();
        let session = json!({"id":"s_1","kind":"terminal","name":null,"labels":{},"status":"idle","statusReason":null,"lifecycle":"running","cwd":"/tmp","pid":1,
            "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","endedAt":null,"lastSeq":1,
            "isolation":{"uid":null,"sandbox":"none","envKeys":[]},"pendingApprovals":[],"agent":null,
            "terminal":{"command":["sh"],"cols":80,"rows":24,"title":null,"exitCode":null,"controller":null}});
        let lines = [
            json!({"seq":1,"ts":"t1","sessionId":"s_1","type":"session.created","data":{"session":session}}),
            json!({"seq":2,"ts":"t2","sessionId":"s_1","type":"session.status","data":{"status":"working","previous":"idle","reason":null,"lifecycle":"running"}}),
        ];
        std::fs::write(dir.path().join("events.ndjson"), lines.iter().map(|l| l.to_string() + "\n").collect::<String>()).unwrap();
        let f = reconstruct_from_events(dir.path()).unwrap();
        assert_eq!(f.session.last_seq, 2);
        assert_eq!(f.session.lifecycle, Lifecycle::Exited);
    }
}
