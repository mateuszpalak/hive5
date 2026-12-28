use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{oneshot, watch};

use crate::agent::policy::{self, Decision};
use crate::agent::read_scope::{self, ReadScope};
use crate::agent::AgentHandle;
use crate::bus::Bus;
use crate::config::Config;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation::{self, Caps, UidAllocator};
use crate::journal::JournalOptions;
use crate::paths::Paths;
use crate::protocol::{DaemonInfo, IsolationInfo, SandboxKind, SessionsCounts};
use crate::session::{ApprovalAnswer, DetachReason, PendingApproval, PrivateState, Session, SessionState};
use crate::signal::StopSignal;
use crate::store;
use crate::terminal::{self, Terminal};
use crate::types::{
    labels_match, CoreApproval, CoreRunnerInfo, CoreSession, Labels, Lifecycle, PermissionMode, SessionKind, SessionSendParams, SessionStatus,
    PROTOCOL_VERSION, VERSION,
};
use crate::util::{now_iso, parse_iso, short_id};

mod attach;
mod egress;
mod events;
mod load;
mod start;

pub use events::{read_session_events, transcript};
pub use start::StartExtras;

pub struct DaemonOptions {
    pub paths: Paths,
    pub config: Config,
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
    egress: Mutex<HashMap<String, crate::egress::EgressProxy>>,
    extra_roots: RwLock<Vec<PathBuf>>,
    shutdown_tx: watch::Sender<bool>,
    closed_tx: watch::Sender<bool>,
    pub runner: Mutex<Option<crate::runner::RunnerHandle>>,
    pub runner_stopping: Mutex<Vec<crate::runner::StoppedRunner>>,
    pub run_registry: Arc<crate::runner::registry::RunRegistry>,
    pub herdr: crate::herdr::HerdrHub,
    pub herdr_live: Arc<crate::herdr_live::LiveHub>,
    pub orca: crate::workspace::ImportHub,
    pub rex: crate::workspace::ImportHub,
    pub clones: crate::repo_clone::CloneHub,
    pub environments: Arc<crate::environment::EnvironmentHub>,
    pub browsers: crate::browser::BrowserHub,
    ingress: Mutex<HashMap<String, crate::environment::ingress::IngressSocket>>,
}

impl Daemon {
    pub fn new(opts: DaemonOptions) -> anyhow::Result<Arc<Self>> {
        let paths = opts.paths;
        store::ensure_private_dir(&paths.state)?;
        crate::review_git::set_scratch_root(paths.review_scratch());
        for d in [paths.sessions(), paths.logs(), paths.scratch(), paths.downloads(), paths.runner_dir()] {
            store::ensure_private_dir(&d)?;
        }
        let cfg = opts.config;
        #[cfg(unix)]
        if nix::unistd::geteuid().is_root() && cfg.isolation.run_as.enabled {
            std::fs::set_permissions(&paths.state, std::os::unix::fs::PermissionsExt::from_mode(0o711))?;
            for d in [paths.homes(), paths.session_runs()] {
                std::fs::create_dir_all(&d)?;
                nix::unistd::chown(&d, Some(nix::unistd::Uid::from_raw(0)), Some(nix::unistd::Gid::from_raw(0))).map_err(std::io::Error::from)?;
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
        let mut folders = cfg.workspace_roots.clone();
        folders.extend([paths.state.clone(), paths.scratch(), paths.worktrees()]);
        crate::host_tools::set_session_folders(folders);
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
            runner_stopping: Mutex::new(Vec::new()),
            run_registry: Arc::default(),
            herdr: crate::herdr::HerdrHub::default(),
            herdr_live: Arc::default(),
            orca: crate::workspace::ImportHub::new(crate::workspace::orca::ID),
            rex: crate::workspace::ImportHub::new(crate::workspace::rex::ID),
            clones: crate::repo_clone::CloneHub::default(),
            environments: Arc::default(),
            browsers: crate::browser::BrowserHub::default(),
            ingress: Mutex::new(HashMap::new()),
            self_exe: opts.self_exe,
            paths,
            cfg,
        });
        d.refresh_herdr_settings();
        d.refresh_orca_settings();
        d.refresh_rex_settings();
        Ok(d)
    }

    pub fn shutdown_signal(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    pub fn closed_signal(&self) -> watch::Receiver<bool> {
        self.closed_tx.subscribe()
    }

    pub fn is_shutting_down(&self) -> bool {
        *self.shutdown_tx.borrow()
    }

    pub fn host_home(&self) -> Option<PathBuf> {
        isolation::host_home_from(self.daemon_env.get("HOME").map(String::as_str))
    }

    pub fn untrusted_bin_roots(&self) -> isolation::BinRoots {
        let home = self.daemon_env.get("HOME").filter(|h| !h.is_empty()).map(PathBuf::from);
        let mut extra: Vec<PathBuf> = self.daemon_env.get("TMPDIR").filter(|t| !t.is_empty()).map(PathBuf::from).into_iter().collect();
        extra.extend(self.cfg.isolation.run_as.config_roots.iter().cloned());
        extra.extend(crate::permission::short_dirs(self));
        for s in self.all_sessions() {
            let spec = s.lock().private.agent_spec.clone();
            extra.extend(spec.into_iter().flat_map(|a| [a.claude_config_dir, a.codex_home]).flatten().map(PathBuf::from));
        }
        let mut roots = isolation::untrusted_bin_roots(home.as_deref(), &self.workspace_roots(), Some(&self.paths.state), &extra);
        roots.protected = self.host_home().map(|h| isolation::protected_program_dirs(&h)).unwrap_or_default();
        roots
    }

    pub fn host_program(&self, program: &str) -> Result<PathBuf, isolation::HostProgram> {
        isolation::resolve_host_program(program, self.daemon_env.get("PATH").map(String::as_str), &self.untrusted_bin_roots())
    }

    pub fn workspace_roots(&self) -> Vec<PathBuf> {
        let mut roots = self.cfg.workspace_roots.clone();
        if roots.is_empty() {
            if let Some(home) = self.daemon_env.get("HOME").filter(|h| !h.is_empty() && h.as_str() != "/") {
                roots.push(PathBuf::from(home));
            }
        }
        roots.push(self.paths.scratch());
        roots.push(self.paths.worktrees());
        roots.extend(self.extra_roots.read().unwrap_or_else(std::sync::PoisonError::into_inner).iter().cloned());
        roots
    }

    pub fn set_extra_roots(&self, roots: Vec<PathBuf>) {
        *self.extra_roots.write().unwrap_or_else(std::sync::PoisonError::into_inner) = roots;
        let mut folders = self.workspace_roots();
        folders.push(self.paths.state.clone());
        crate::host_tools::set_session_folders(folders);
    }

    pub fn attachment_allowed(&self, canon: &Path) -> bool {
        let mut roots = self.workspace_roots();
        roots.push(self.paths.downloads());
        isolation::inside_roots(&roots, canon)
    }

    pub fn get(&self, id: &str) -> RpcResult<Arc<Session>> {
        self.sessions.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(id).cloned().ok_or_else(|| RpcError::session_not_found(id))
    }

    pub fn all_sessions(&self) -> Vec<Arc<Session>> {
        self.sessions.lock().unwrap_or_else(std::sync::PoisonError::into_inner).values().cloned().collect()
    }

    fn agent_handle(&self, id: &str) -> Option<AgentHandle> {
        self.agents.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(id).cloned()
    }

    fn terminal(&self, id: &str) -> Option<Arc<Terminal>> {
        self.terminals.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(id).cloned()
    }

    fn register(&self, s: &Arc<Session>) {
        self.sessions.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(s.id.clone(), s.clone());
    }

    fn unregister(&self, id: &str) {
        self.sessions.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(id);
        self.agents.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(id);
        self.terminals.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(id);
    }

    pub fn forget_agent(&self, id: &str) {
        self.agents.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(id);
    }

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
        let data = json!({"status": status, "previous": previous, "reason": reason, "lifecycle": st.info.lifecycle});
        st.info.status = status;
        st.info.status_reason = reason;
        st.info.updated_at = now_iso();
        self.emit(s, st, "session.status", data);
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
            self.caps.cgroup.release(&s.id);
        }
        let status = st.info.status;
        let reason = st.info.status_reason.clone();
        self.emit(s, st, "session.status", json!({"status": status, "previous": status, "reason": reason, "lifecycle": lifecycle}));
    }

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

    pub fn exchange_dir(&self, s: &Session) -> PathBuf {
        self.paths.session_run_dir(&s.id)
    }

    pub fn ready_exchange_dir(&self, s: &Session) -> std::io::Result<PathBuf> {
        let uid = s.lock().private.plan.uid;
        #[cfg(unix)]
        if let Some(uid) = uid {
            return self.prepare_exchange_dir(&s.id, uid);
        }
        #[cfg(unix)]
        isolation::open_private_chain(&self.paths.state, &[("srun", 0o711), (s.id.as_str(), 0o750)], None)?;
        #[cfg(not(unix))]
        {
            let _ = uid;
            std::fs::create_dir_all(self.exchange_dir(s))?;
        }
        Ok(self.exchange_dir(s))
    }

    pub fn seatbelt_private_tmp(
        &self,
        s: &Session,
        plan: &isolation::Plan,
        env: &mut std::collections::BTreeMap<String, String>,
        helpers: &mut crate::sandbox::Helpers,
    ) -> RpcResult<()> {
        if plan.seatbelt.is_some() && plan.bwrap.is_none() {
            helpers.private_tmp = Some(self.private_tmp(s, plan, env)?);
        }
        Ok(())
    }

    pub fn private_tmp(&self, s: &Session, plan: &isolation::Plan, env: &mut std::collections::BTreeMap<String, String>) -> RpcResult<PathBuf> {
        let short = if plan.uid.is_none() { crate::permission::short_private_tmp(self, &s.id) } else { None };
        let dir = if let Some(dir) = short {
            dir
        } else {
            let dir = self.paths.session_run_dir(&s.id).join("tmp");
            #[cfg(unix)]
            {
                let mode = if plan.uid.is_some() { 0o770 } else { 0o700 };
                isolation::open_private_chain(&self.paths.state, &[("srun", 0o711), (s.id.as_str(), 0o750), ("tmp", mode)], plan.uid)
                    .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot prepare the session temp folder: {e}")))?;
            }
            dir
        };
        let value = dir.to_string_lossy().into_owned();
        for key in ["TMPDIR", "TMP", "TEMP"] {
            env.insert(key.into(), value.clone());
        }
        env.insert("TMPPREFIX".into(), format!("{value}/zsh"));
        env.insert("CLANG_MODULE_CACHE_PATH".into(), format!("{value}/clang-module-cache"));
        Ok(dir)
    }

    pub fn prepare_attachment_dir(&self, s: &Session, turn: Option<u32>) -> std::io::Result<crate::agent::input::AttachmentDir> {
        let group = s.lock().private.plan.uid;
        let turn = turn.map(|t| t.to_string());
        let mut path = self.paths.session_run_dir(&s.id).join(read_scope::ATTACHMENTS_DIR);
        if let Some(t) = &turn {
            path.push(t);
        }
        #[cfg(unix)]
        {
            let mut chain = vec![("srun", 0o711), (s.id.as_str(), 0o750), (read_scope::ATTACHMENTS_DIR, 0o750)];
            if let Some(t) = &turn {
                chain.push((t.as_str(), 0o750));
            }
            let handle = isolation::open_private_chain(&self.paths.state, &chain, group)?;
            Ok(crate::agent::input::AttachmentDir { path, group, handle: Some(Arc::new(handle)) })
        }
        #[cfg(not(unix))]
        {
            std::fs::create_dir_all(&path)?;
            Ok(crate::agent::input::AttachmentDir { path, group, handle: None })
        }
    }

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
                t.write(&data).await?;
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
            t.interrupt();
        }
        Ok(s.snapshot())
    }

    pub async fn kill(&self, id: &str, signal: StopSignal, remove: bool) -> RpcResult<Option<CoreSession>> {
        let s = self.get(id)?;
        if let Some(h) = self.agent_handle(id) {
            h.kill(signal).await;
        } else if let Some(t) = self.terminal(id) {
            t.kill(signal, "killed").await;
        }
        {
            let mut st = s.lock();
            if st.info.lifecycle != Lifecycle::Exited {
                self.cancel_approvals(&s, &mut st, "Session ended");
                self.set_lifecycle(&s, &mut st, Lifecycle::Exited);
                st.info.ended_at = Some(now_iso());
                self.emit(&s, &mut st, "session.exited", json!({"exitCode": null, "signal": signal.as_str(), "reason": "killed"}));
                if matches!(st.info.status, SessionStatus::Working | SessionStatus::Blocked) {
                    self.set_status(&s, &mut st, SessionStatus::Idle, Some("killed".into()));
                }
                s.persist_locked(&st);
            }
            drop(st);
        }
        s.detach_all(DetachReason::Exited);
        self.forget_agent(id);
        crate::session_skills::remove(&self.paths.state, id);
        if remove {
            let dirs = self.unregister_removed(&s);
            let id = s.id.clone();
            let owner = session_owner(&s);
            if let Err(e) = tokio::task::spawn_blocking(move || remove_dirs(&id, &dirs, owner)).await {
                tracing::warn!(session = %s.id, error = %e, "removing session dirs failed");
            }
            return Ok(None);
        }
        self.bus.close_session_file(id);
        Ok(Some(s.snapshot()))
    }

    fn remove_session(&self, s: &Arc<Session>) {
        let dirs = self.unregister_removed(s);
        remove_dirs(&s.id, &dirs, session_owner(s));
    }

    fn unregister_removed(&self, s: &Arc<Session>) -> Vec<PathBuf> {
        self.stop_egress(&s.id);
        {
            let mut st = s.lock();
            self.emit(s, &mut st, "session.removed", json!({}));
        }
        s.detach_all(DetachReason::Removed);
        self.caps.cgroup.release(&s.id);
        self.unregister(&s.id);
        self.bus.forget_session(&s.id);
        let mut dirs = vec![s.dir.clone(), self.paths.session_run_dir(&s.id)];
        dirs.extend(crate::permission::short_tmp_dirs(self, &s.id));
        dirs
    }

    pub fn approve(&self, p: &ApproveParams) -> RpcResult<CoreSession> {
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

    pub async fn permission_request(&self, session_id: &str, tool: String, input: Value, tool_use_id: Option<String>) -> ApprovalAnswer {
        let Ok(s) = self.get(session_id) else {
            return ApprovalAnswer::Deny { message: "The session does not exist".into() };
        };
        let (input, outside) = match read_scope::of_call(self, &s, &tool, &input) {
            ReadScope::Own => (input, false),
            ReadScope::Outside { shown_input } => (shown_input, true),
            ReadScope::Refused(message) => return ApprovalAnswer::Deny { message: message.into() },
        };
        let rx = {
            let mut st = s.lock();
            let (mode, extra) = match (&st.info.agent, &st.private.agent_spec) {
                (Some(a), Some(spec)) => (a.permission_mode, spec.allowed_tools.clone().unwrap_or_default()),
                _ => return ApprovalAnswer::Deny { message: "This is not an agent session".into() },
            };
            match if outside { Decision::Ask } else { policy::decide(mode, &tool, &extra) } {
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
            self.set_status(&s, &mut st, SessionStatus::Blocked, Some(approval.title));
            s.persist_locked(&st);
            drop(st);
            rx
        };
        rx.await.unwrap_or(ApprovalAnswer::Deny { message: "Turn interrupted".into() })
    }

    pub fn terminal_lines(&self, id: &str, scrollback: usize) -> Vec<String> {
        self.terminal(id).map(|t| t.screen(scrollback).lines).unwrap_or_default()
    }

    pub fn report_environment(&self, session_id: &str, report: &crate::environment::EnvironmentReport) {
        let Ok(s) = self.get(session_id) else { return };
        let mut st = s.lock();
        self.emit(&s, &mut st, "run.environment", json!({"environment": report}));
        st.private.environment_active = report.state.is_active();
        s.persist_locked(&st);
        drop(st);
    }

    pub fn environment_ended(&self, session_id: &str) {
        let Ok(s) = self.get(session_id) else { return };
        let mut st = s.lock();
        if std::mem::take(&mut st.private.environment_active) {
            s.persist_locked(&st);
        }
        drop(st);
    }

    pub fn read(&self, p: &ReadParams) -> RpcResult<Value> {
        let s = self.get(&p.session_id)?;
        let format = p.format.as_deref().unwrap_or("events");
        match format {
            "screen" => {
                let t = self.terminal(&s.id);
                let screen = if let Some(t) = t {
                    t.screen(p.scrollback_lines.unwrap_or(0))
                } else {
                    let st = s.lock();
                    let Some(ti) = &st.info.terminal else {
                        return Err(RpcError::invalid_state(ErrorReason::NotTerminal, "Only terminal sessions have a screen"));
                    };
                    let screen = terminal::saved_screen(&s.dir, ti);
                    drop(st);
                    screen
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
                let next = events.last().map_or(from, |e| e.seq);
                Ok(json!({"format": "events", "events": events, "nextSeq": next, "more": more}))
            }
            other => Err(RpcError::invalid_params(format!("Unknown format {other}"))),
        }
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
            runner: (runner.state != crate::types::RunnerState::Disabled).then_some(runner),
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

    pub fn refresh_herdr_settings(&self) {
        self.herdr.set_settings(crate::herdr::effective_settings(&self.paths, &self.cfg));
        if !self.herdr.settings().import {
            self.herdr_live.close_source("herdr:");
        }
    }

    pub fn refresh_orca_settings(&self) {
        self.orca.set_settings(crate::workspace::orca::effective_settings(&self.paths, &self.cfg));
        if !self.orca.settings().import {
            self.herdr_live.close_source("orca:");
        }
    }

    pub fn refresh_rex_settings(&self) {
        self.rex.set_settings(crate::workspace::rex::effective_settings(&self.paths, &self.cfg));
        if !self.rex.settings().import {
            self.herdr_live.close_source("rex:");
        }
    }

    pub fn runner_info(&self) -> CoreRunnerInfo {
        match self.runner.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref() {
            Some(r) => r.info(),
            None => crate::runner::RunnerHandle::info_from_disk(&self.paths),
        }
    }

    pub fn report_providers(&self) -> bool {
        match self.runner.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref() {
            Some(r) => {
                r.report_providers();
                true
            }
            None => false,
        }
    }

    pub fn report_limits(&self) -> bool {
        match self.runner.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref() {
            Some(r) => {
                r.report_limits();
                true
            }
            None => false,
        }
    }

    pub fn features(&self) -> Vec<&'static str> {
        let mut f = vec!["agent", "terminal", "approvals", "replay", "runner", "herdr", "codex"];
        if self.cfg.isolation.run_as.enabled && self.caps.root {
            f.push("run_as");
        }
        if self.caps.bwrap.is_some() {
            f.push("bwrap");
        }
        if self.caps.seatbelt.is_some() {
            f.push("seatbelt");
        }
        if self.caps.bwrap.is_some() && self.caps.seccomp {
            f.push("seccomp");
        }
        if self.caps.cgroup.kind() != crate::types::CgroupKind::None {
            f.push("cgroup");
        }
        f
    }

    pub fn retention(&self) {
        let now = time::OffsetDateTime::now_utc();
        let retention = whole_days(self.cfg.session_retention_days);
        let suspended_max = whole_days(self.cfg.suspended_retention_days);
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

    pub async fn shutdown(&self, drain: bool, timeout: Duration, reason: &str) {
        if self.shutdown_tx.send_replace(true) {
            return;
        }
        self.emit_server("server.stopping", json!({"reason": reason}));
        self.clones.cancel_all();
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
        crate::runner::wait_all_stopped(self).await;
        let agents: Vec<AgentHandle> = self.agents.lock().unwrap_or_else(std::sync::PoisonError::into_inner).values().cloned().collect();
        futures_util::future::join_all(agents.iter().map(super::agent::AgentHandle::suspend)).await;
        let terminals: Vec<Arc<Terminal>> = self.terminals.lock().unwrap_or_else(std::sync::PoisonError::into_inner).values().cloned().collect();
        futures_util::future::join_all(terminals.iter().map(|t| t.kill(StopSignal::Term, "daemon_restart"))).await;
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

fn whole_days(days: u64) -> time::Duration {
    time::Duration::seconds(i64::try_from(days).unwrap_or(i64::MAX).saturating_mul(86_400))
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

fn session_owner(s: &Session) -> u32 {
    let uid = s.lock().private.plan.uid;
    #[cfg(unix)]
    return uid.unwrap_or_else(|| nix::unistd::geteuid().as_raw());
    #[cfg(not(unix))]
    uid.unwrap_or(0)
}

fn remove_dirs(session: &str, dirs: &[PathBuf], owner: u32) {
    let Some((dir, rest)) = dirs.split_first() else { return };
    if let Err(e) = std::fs::remove_dir_all(dir) {
        tracing::warn!(session = %session, error = %e, "removing session dir failed");
    }
    for extra in rest.iter().filter(|d| std::fs::symlink_metadata(d).is_ok()) {
        if let Err(e) = isolation::remove_tree_forcefully(extra, owner) {
            tracing::warn!(session = %session, path = %extra.display(), error = %e, "removing a session folder failed");
        }
    }
}
