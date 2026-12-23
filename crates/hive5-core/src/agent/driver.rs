use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use super::{AgentHandle, Cmd, TurnStatus};
use crate::agent_config::{ConfigFolder, CredentialLink};
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation::{self, Plan};
use crate::rpc::framing::{FrameError, LineReader};
use crate::sandbox::Helpers;
use crate::session::{QueuedSend, Session, SessionState, MAX_QUEUE};
use crate::signal::{signal_group, ProcSignal, StopSignal};
use crate::store;
use crate::types::{AttachmentInput, Lifecycle, SendMode, SessionStatus, TokenUsage};
use crate::util::{now_iso, tail_utf8};

const STDERR_RING: usize = 64 * 1024;
const LOG_MAX: u64 = 20 * 1024 * 1024;
const MAX_STDOUT_LINE: usize = 64 * 1024 * 1024;
const KILL_GRACE: Duration = Duration::from_secs(5);
const STDOUT_QUEUE: usize = 256;

pub(super) enum ProcMsg {
    Line(u64, String),
    Exit(u64, Option<i32>, Option<String>),
    Write(u64, Value),
}

pub(super) struct Proc {
    pub(super) pid: u32,
    stdin: Option<mpsc::UnboundedSender<String>>,
    _credentials: Option<CredentialLink>,
}

pub(super) struct Turn<T> {
    pub(super) number: u32,
    pub(super) interrupt_at: Option<Instant>,
    sigint_sent: bool,
    pub(super) state: T,
}

#[derive(PartialEq, Eq, Clone, Copy)]
pub(super) enum Stopping {
    No,
    Idle,
    Shutdown,
    Kill,
}

pub(super) struct Launch {
    pub(super) argv: Vec<String>,
    pub(super) read_only: Vec<PathBuf>,
    pub(super) daemon_binds: Vec<PathBuf>,
    pub(super) config: Option<ConfigFolder>,
    pub(super) helpers: Helpers,
    pub(super) plan: Plan,
    pub(super) env: BTreeMap<String, String>,
    pub(super) cwd: PathBuf,
    pub(super) dir: PathBuf,
}

pub(super) trait Driver: Sized + Send + 'static {
    type TurnState: Send;
    const NAME: &'static str;
    const TITLE: &'static str;
    const INTERRUPT_SIGINT_AFTER: Option<Duration>;
    const INTERRUPT_KILL_AFTER: Duration;

    fn launch(a: &mut Actor<Self>) -> RpcResult<Launch>;
    fn not_found() -> RpcError;
    fn after_spawn(_a: &mut Actor<Self>) {}
    const SAVES_IMAGES: bool;

    fn begin_turn(a: &mut Actor<Self>, content: Vec<Value>, number: u32) -> RpcResult<Self::TurnState>;
    async fn send_turn(a: &mut Actor<Self>, spawned: bool);
    async fn steer(a: &mut Actor<Self>, content: Vec<Value>) -> RpcResult<()>;
    fn mark_interrupt(_a: &mut Actor<Self>) {}
    async fn interrupt_process(a: &mut Actor<Self>);
    async fn on_line(a: &mut Actor<Self>, line: &str);
    fn on_process_gone(_a: &mut Actor<Self>) {}
    async fn recover_exit(_a: &mut Actor<Self>) -> bool {
        false
    }
    fn turn_usage(a: &mut Actor<Self>, t: &Turn<Self::TurnState>) -> Option<TokenUsage>;
    fn session_id(a: &Actor<Self>, st: &SessionState) -> Option<String>;
    fn after_finish(_a: &mut Actor<Self>) {}
    fn on_stopped(_a: &mut Actor<Self>) {}
}

pub(super) struct Actor<D: Driver> {
    pub(super) d: Arc<Daemon>,
    pub(super) s: Arc<Session>,
    rx: mpsc::UnboundedReceiver<Cmd>,
    pub(super) proc_tx: mpsc::UnboundedSender<ProcMsg>,
    proc_rx: mpsc::UnboundedReceiver<ProcMsg>,
    stdout_tx: mpsc::Sender<ProcMsg>,
    stdout_rx: mpsc::Receiver<ProcMsg>,
    pub(super) proc: Option<Proc>,
    pub(super) gen: u64,
    pub(super) turn: Option<Turn<D::TurnState>>,
    idle_at: Option<Instant>,
    stopping: Stopping,
    force_kill_at: Option<Instant>,
    waiters: Vec<oneshot::Sender<()>>,
    stderr: Arc<Mutex<VecDeque<u8>>>,
    pending_start: Option<QueuedSend>,
    pub(super) drv: D,
}

pub(super) async fn sleep_until_opt(at: Option<Instant>) {
    match at {
        Some(t) => tokio::time::sleep_until(t).await,
        None => std::future::pending::<()>().await,
    }
}

impl<D: Driver> Actor<D> {
    pub(super) fn new(d: Arc<Daemon>, s: Arc<Session>, drv: D) -> (Self, AgentHandle) {
        let (tx, rx) = mpsc::unbounded_channel();
        let (proc_tx, proc_rx) = mpsc::unbounded_channel();
        let (stdout_tx, stdout_rx) = mpsc::channel(STDOUT_QUEUE);
        let actor = Self {
            d,
            s,
            rx,
            proc_tx,
            proc_rx,
            stdout_tx,
            stdout_rx,
            proc: None,
            gen: 0,
            turn: None,
            idle_at: None,
            stopping: Stopping::No,
            force_kill_at: None,
            waiters: Vec::new(),
            stderr: Arc::new(Mutex::new(VecDeque::new())),
            pending_start: None,
            drv,
        };
        (actor, AgentHandle { tx })
    }

    pub(super) async fn run(mut self) {
        loop {
            while self.turn.is_none() {
                let Some(q) = self.pending_start.take() else { break };
                if let Err(e) = self.start_turn(q.text, q.mode.as_str(), q.attachments).await {
                    tracing::warn!(session = %self.s.id, error = %e, "queued {} turn could not start", D::NAME);
                }
            }
            let deadline = self.next_deadline();
            tokio::select! {
                cmd = self.rx.recv() => match cmd {
                    Some(c) => self.on_cmd(c).await,
                    None => break,
                },
                Some(msg) = self.proc_rx.recv() => self.on_proc(msg).await,
                Some(msg) = self.stdout_rx.recv() => self.on_proc(msg).await,
                () = sleep_until_opt(deadline) => self.on_deadline(),
            }
            if matches!(self.stopping, Stopping::Kill | Stopping::Shutdown) && self.proc.is_none() {
                break;
            }
        }
        D::on_stopped(&mut self);
        for w in self.waiters.drain(..) {
            let _ = w.send(());
        }
    }

    fn interrupt_wait(t: &Turn<D::TurnState>) -> Duration {
        match D::INTERRUPT_SIGINT_AFTER {
            Some(after) if !t.sigint_sent => after,
            _ => D::INTERRUPT_KILL_AFTER,
        }
    }

    fn next_deadline(&self) -> Option<Instant> {
        let interrupt = self.turn.as_ref().and_then(|t| t.interrupt_at.map(|at| at + Self::interrupt_wait(t)));
        [self.idle_at, self.force_kill_at, interrupt].into_iter().flatten().min()
    }

    fn on_deadline(&mut self) {
        let now = Instant::now();
        if self.force_kill_at.is_some_and(|t| t <= now) {
            self.force_kill_at = None;
            if let Some(p) = &self.proc {
                signal_group(p.pid, ProcSignal::Kill);
            }
        }
        if self.idle_at.is_some_and(|t| t <= now) {
            self.idle_at = None;
            let queue_empty = self.s.lock().private.queue.is_empty();
            if self.turn.is_none() && self.proc.is_some() && queue_empty && self.stopping == Stopping::No {
                tracing::debug!(session = %self.s.id, "idle timeout: suspending {}", D::NAME);
                self.stopping = Stopping::Idle;
                self.stop_process(ProcSignal::Term);
            }
        }
        let pid = self.proc.as_ref().map(|p| p.pid);
        let Some(t) = self.turn.as_mut() else { return };
        let Some(at) = t.interrupt_at else { return };
        match D::INTERRUPT_SIGINT_AFTER {
            Some(after) if !t.sigint_sent => {
                if now >= at + after {
                    t.sigint_sent = true;
                    if let Some(pid) = pid {
                        signal_group(pid, ProcSignal::Int);
                    }
                }
            }
            _ => {
                if now >= at + D::INTERRUPT_KILL_AFTER {
                    t.interrupt_at = None;
                    if let Some(pid) = pid {
                        signal_group(pid, ProcSignal::Kill);
                    }
                }
            }
        }
    }

    pub(super) fn arm_idle(&mut self) {
        let secs = {
            let st = self.s.lock();
            st.private.agent_spec.as_ref().and_then(|s| s.idle_timeout_sec).unwrap_or(self.d.cfg.agent_idle_timeout_sec)
        };
        self.idle_at = if secs == 0 { None } else { Some(Instant::now() + Duration::from_secs(secs)) };
    }

    async fn on_cmd(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::StartTurn { text, mode, attachments, reply } => {
                let r = if self.turn.is_some() {
                    self.enqueue(QueuedSend { text, mode: SendMode::Queue, attachments }, false).map(|()| 0)
                } else {
                    self.start_turn(text, &mode, attachments).await
                };
                let _ = reply.send(r);
            }
            Cmd::Send { text, mode, attachments, reply } => {
                let r = self.on_send(text, mode, attachments).await;
                let _ = reply.send(r);
            }
            Cmd::Interrupt { reply } => {
                self.interrupt().await;
                let _ = reply.send(());
            }
            Cmd::Kill { signal, reply } => {
                self.kill(signal);
                if self.proc.is_some() {
                    self.waiters.push(reply);
                } else {
                    let _ = reply.send(());
                }
            }
            Cmd::Suspend { reply } => self.suspend(reply),
        }
    }

    fn suspend(&mut self, reply: oneshot::Sender<()>) {
        if self.stopping == Stopping::Kill {
            let _ = reply.send(());
            return;
        }
        self.stopping = Stopping::Shutdown;
        self.idle_at = None;
        if self.proc.is_some() {
            {
                let mut st = self.s.lock();
                if self.turn.is_none() {
                    self.d.set_lifecycle(&self.s, &mut st, Lifecycle::Suspended);
                }
                self.s.persist_locked(&st);
            }
            self.stop_process(ProcSignal::Term);
            self.waiters.push(reply);
        } else {
            let _ = reply.send(());
        }
    }

    async fn on_send(&mut self, text: String, mode: SendMode, attachments: Vec<AttachmentInput>) -> RpcResult<(Option<u32>, bool)> {
        if self.stopping == Stopping::Kill || self.s.lock().info.lifecycle == Lifecycle::Exited {
            return Err(RpcError::invalid_state(ErrorReason::SessionExited, "The session has exited"));
        }
        if self.stopping == Stopping::Shutdown {
            return Err(RpcError::invalid_state(ErrorReason::ShuttingDown, "Hive5 Core is shutting down"));
        }
        let Some(turn) = self.turn.as_ref().map(|t| t.number) else {
            let n = self.start_turn(text, mode.as_str(), attachments).await?;
            return Ok((Some(n), false));
        };
        match mode {
            SendMode::Steer => {
                let content = self.content_of(&text, attachments, turn).await?;
                D::steer(self, content).await?;
                Ok((Some(turn), false))
            }
            SendMode::Queue => {
                self.enqueue(QueuedSend { text, mode, attachments }, false)?;
                Ok((None, true))
            }
            SendMode::Interrupt => {
                self.enqueue(QueuedSend { text, mode, attachments }, true)?;
                self.interrupt().await;
                Ok((None, true))
            }
        }
    }

    fn enqueue(&self, q: QueuedSend, front: bool) -> RpcResult<()> {
        let mut st = self.s.lock();
        if st.private.queue.len() >= MAX_QUEUE {
            return Err(RpcError::limit(ErrorReason::QueueFull, "The message queue is full (max. 32)"));
        }
        if front {
            st.private.queue.push_front(q);
        } else {
            st.private.queue.push_back(q);
        }
        let n = u32::try_from(st.private.queue.len()).unwrap_or(u32::MAX);
        if let Some(a) = st.info.agent.as_mut() {
            a.queued = n;
        }
        self.s.persist_locked(&st);
        drop(st);
        Ok(())
    }

    async fn content_of(&self, text: &str, attachments: Vec<AttachmentInput>, turn: u32) -> RpcResult<Vec<Value>> {
        let dir = if attachments.is_empty() {
            None
        } else {
            Some(self.d.prepare_attachment_dir(&self.s, Some(turn)).map_err(|e| RpcError::internal(format!("Cannot save the attachment: {e}")))?)
        };
        let (d, text) = (self.d.clone(), text.to_string());
        tokio::task::spawn_blocking(move || super::input::user_content(&text, &attachments, dir.as_ref(), D::SAVES_IMAGES, &|p| d.attachment_allowed(p)))
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?
    }

    async fn start_turn(&mut self, text: String, mode: &str, attachments: Vec<AttachmentInput>) -> RpcResult<u32> {
        self.idle_at = None;
        let number = self.s.lock().info.agent.as_ref().map_or(1, |a| a.turns + 1);
        let content = self.content_of(&text, attachments, number).await?;
        let state = D::begin_turn(self, content, number)?;
        {
            let mut st = self.s.lock();
            if let Some(a) = st.info.agent.as_mut() {
                a.turns = number;
                a.turn_in_progress = true;
            }
            st.private.current_input = Some(text.clone());
            self.d.emit(&self.s, &mut st, "agent.turn.started", json!({"turn": number, "input": text, "mode": mode}));
            self.d.set_status(&self.s, &mut st, SessionStatus::Working, None);
            self.s.persist_locked(&st);
            drop(st);
        }
        self.turn = Some(Turn { number, interrupt_at: None, sigint_sent: false, state });
        let spawned = self.proc.is_none();
        if spawned {
            if let Err(e) = self.spawn(true) {
                self.finish_turn(TurnStatus::Failed, None, Some(e.message));
                return Ok(number);
            }
        }
        D::send_turn(self, spawned).await;
        Ok(number)
    }

    pub(super) fn write_line(&mut self, line: &str) {
        let Some(p) = self.proc.as_mut() else { return };
        let Some(stdin) = p.stdin.as_ref() else { return };
        if stdin.send(line.to_string()).is_err() {
            tracing::warn!(session = %self.s.id, "writing to {} stdin failed", D::NAME);
        }
    }

    pub(super) fn write_json(&mut self, msg: &Value) {
        let mut line = msg.to_string();
        line.push('\n');
        self.write_line(&line);
    }

    async fn interrupt(&mut self) {
        let Some(t) = self.turn.as_mut() else { return };
        if t.interrupt_at.is_some() {
            return;
        }
        t.interrupt_at = Some(Instant::now());
        D::mark_interrupt(self);
        {
            let mut st = self.s.lock();
            self.d.cancel_approvals(&self.s, &mut st, "Turn interrupted");
            self.s.persist_locked(&st);
        }
        if self.proc.is_none() {
            self.finish_turn(TurnStatus::Cancelled, None, Some("Cancelled".into()));
            return;
        }
        D::interrupt_process(self).await;
    }

    fn kill(&mut self, signal: StopSignal) {
        if self.stopping == Stopping::Kill {
            return;
        }
        self.stopping = Stopping::Kill;
        self.idle_at = None;
        {
            let mut st = self.s.lock();
            self.d.cancel_approvals(&self.s, &mut st, "Session ended");
            st.private.queue.clear();
            if let Some(a) = st.info.agent.as_mut() {
                a.queued = 0;
            }
        }
        if self.turn.is_some() {
            self.finish_turn(TurnStatus::Cancelled, None, Some("Session ended".into()));
        }
        {
            let mut st = self.s.lock();
            if st.info.lifecycle != Lifecycle::Exited {
                self.d.set_lifecycle(&self.s, &mut st, Lifecycle::Exited);
                st.info.ended_at = Some(now_iso());
                self.d.emit(&self.s, &mut st, "session.exited", json!({"exitCode": null, "signal": signal.as_str(), "reason": "killed"}));
                if matches!(st.info.status, SessionStatus::Working | SessionStatus::Blocked) {
                    self.d.set_status(&self.s, &mut st, SessionStatus::Idle, Some("killed".into()));
                }
            }
            self.s.persist_locked(&st);
        }
        self.stop_process(signal.into());
    }

    pub(super) fn stop_process(&mut self, signal: ProcSignal) {
        if let Some(p) = self.proc.as_mut() {
            p.stdin = None;
            signal_group(p.pid, signal);
            self.force_kill_at = Some(Instant::now() + KILL_GRACE);
        }
    }

    async fn on_proc(&mut self, msg: ProcMsg) {
        match msg {
            ProcMsg::Line(gen, line) if gen == self.gen => D::on_line(self, &line).await,
            ProcMsg::Exit(gen, code, signal) if gen == self.gen => self.on_exit(code, signal).await,
            ProcMsg::Write(gen, msg) if gen == self.gen => self.write_json(&msg),
            _ => {}
        }
    }

    pub(super) fn stderr_tail(&self) -> String {
        let bytes: Vec<u8> = self.stderr.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter().copied().collect();
        tail_utf8(&bytes, 2000)
    }

    pub(super) fn clear_stderr(&self) {
        self.stderr.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clear();
    }

    async fn on_exit(&mut self, code: Option<i32>, signal: Option<String>) {
        self.proc = None;
        D::on_process_gone(self);
        self.force_kill_at = None;
        match self.stopping {
            Stopping::Kill | Stopping::Shutdown => {
                for w in self.waiters.drain(..) {
                    let _ = w.send(());
                }
                return;
            }
            Stopping::Idle => {
                self.stopping = Stopping::No;
                let mut st = self.s.lock();
                self.d.set_lifecycle(&self.s, &mut st, Lifecycle::Suspended);
                self.s.persist_locked(&st);
                return;
            }
            Stopping::No => {}
        }
        if D::recover_exit(self).await {
            return;
        }
        {
            let mut st = self.s.lock();
            self.d.set_lifecycle(&self.s, &mut st, Lifecycle::Suspended);
            self.s.persist_locked(&st);
        }
        let interrupted = self.turn.as_ref().is_some_and(|t| t.interrupt_at.is_some());
        if self.turn.is_some() {
            if interrupted {
                self.finish_turn(TurnStatus::Cancelled, None, Some("Cancelled".into()));
            } else {
                let code_s = code.map(|c| c.to_string()).or(signal).unwrap_or_else(|| "?".into());
                let tail = self.stderr_tail();
                let last_lines: Vec<&str> = tail.lines().rev().take(5).collect::<Vec<_>>().into_iter().rev().collect();
                let mut msg = format!("The {} process exited unexpectedly (code {code_s})", D::TITLE);
                if !last_lines.is_empty() {
                    msg.push_str(": ");
                    msg.push_str(&last_lines.join("\n"));
                }
                self.finish_turn(TurnStatus::Failed, None, Some(msg));
            }
        } else if code.is_some_and(|c| c != 0) || signal.is_some() {
            let mut st = self.s.lock();
            let code_s = code.map(|c| c.to_string()).or(signal).unwrap_or_default();
            self.d.set_status(&self.s, &mut st, SessionStatus::Error, Some(format!("The {} process exited unexpectedly (code {code_s})", D::TITLE)));
            self.s.persist_locked(&st);
        }
    }

    pub(super) fn finish_turn(&mut self, status: TurnStatus, result: Option<&str>, error: Option<String>) {
        let Some(t) = self.turn.take() else { return };
        let usage = D::turn_usage(self, &t);
        let next = {
            let mut st = self.s.lock();
            self.d.cancel_approvals(&self.s, &mut st, "Turn interrupted");
            let session_id = D::session_id(self, &st);
            if let Some(a) = st.info.agent.as_mut() {
                a.turn_in_progress = false;
                a.last_result = result.map(str::to_string);
                a.last_error.clone_from(&error);
                if usage.is_some() {
                    a.usage.clone_from(&usage);
                }
            }
            st.private.current_input = None;
            self.d.emit(
                &self.s,
                &mut st,
                "agent.turn.finished",
                json!({"turn": t.number, "status": status.as_str(), "result": result, "error": error, "usage": usage, "claudeSessionId": session_id}),
            );
            let next = if self.stopping == Stopping::Kill || st.info.lifecycle == Lifecycle::Exited { None } else { st.private.queue.pop_front() };
            let n = u32::try_from(st.private.queue.len()).unwrap_or(u32::MAX);
            if let Some(a) = st.info.agent.as_mut() {
                a.queued = n;
            }
            if next.is_none() && st.info.lifecycle != Lifecycle::Exited {
                match status {
                    TurnStatus::Succeeded => self.d.set_status(&self.s, &mut st, SessionStatus::Done, None),
                    TurnStatus::Cancelled => self.d.set_status(&self.s, &mut st, SessionStatus::Idle, Some("interrupted".into())),
                    TurnStatus::Failed => self.d.set_status(&self.s, &mut st, SessionStatus::Error, error),
                }
            }
            self.s.persist_locked(&st);
            drop(st);
            next
        };
        D::after_finish(self);
        match next {
            Some(q) => self.pending_start = Some(q),
            None => self.arm_idle(),
        }
    }

    fn explicit_config_dirs(&self) -> Vec<PathBuf> {
        let spec = self.s.lock().private.agent_spec.clone();
        spec.into_iter().flat_map(|s| [s.claude_config_dir, s.codex_home]).flatten().map(PathBuf::from).collect()
    }

    pub(super) fn spawn(&mut self, emit_lifecycle: bool) -> RpcResult<()> {
        let Launch { argv, read_only, daemon_binds, config, mut helpers, plan, mut env, cwd, dir } = D::launch(self)?;
        self.d.seatbelt_private_tmp(&self.s, &plan, &mut env, &mut helpers)?;
        isolation::recheck_session_paths(&self.d.workspace_roots(), &self.d.paths.state, &cwd, &plan)?;
        let home = self.d.host_home();
        for path in std::iter::once(&cwd).chain(plan.writable.iter()) {
            isolation::refuse_protected_path(path, home.as_deref(), "session folder")
                .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.message))?;
        }
        isolation::refuse_unprotected_codex(&plan, &cwd, home.as_deref()).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.message))?;
        let session_user = plan.uid.zip(plan.gid);
        let own_home = plan.uid.map(|uid| self.d.paths.homes().join(uid.to_string()));
        let pinning = plan.bwrap.is_some() && self.d.caps.bwrap_bind_fd;
        let explicit = self.explicit_config_dirs();
        let check = |binds: &[PathBuf]| isolation::recheck_binds(&self.d.paths.state, binds, &explicit, session_user, own_home.as_deref(), !pinning);
        let ConfigAccess { binds: checked_binds, read_only: config_read_only, credentials } =
            config_access(config.as_ref(), &plan, &dir, &explicit, &mut helpers, check)?;
        let binds: Vec<PathBuf> = daemon_binds.into_iter().chain(checked_binds.iter().map(|(dest, _)| dest.clone())).collect();
        let attachments = self.d.prepare_attachment_dir(&self.s, None).map_err(|e| RpcError::internal(format!("Cannot prepare the attachment folder: {e}")))?;
        let ro: Vec<PathBuf> =
            self.d.self_exe.parent().map(PathBuf::from).into_iter().chain(read_only).chain([attachments.path]).chain(config_read_only).collect();
        let (mut pinned, pins) = if pinning {
            let mounts = isolation::session_mounts(&plan, &cwd, &ro, &binds, &argv, &helpers);
            let (mut pins, targets) = isolation::MountPins::new(mounts, &isolation::pin_candidates(&plan, &cwd, &checked_binds));
            let pinned = isolation::Pinned::open(&targets)
                .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot open the session folders: {e}")))?;
            pins.fds = pinned.sources();
            (pinned, Some(pins))
        } else {
            (isolation::Pinned::default(), None)
        };
        let (argv, used) = isolation::sandbox_argv_pinned(&plan, &cwd, &ro, &binds, &argv, &helpers, &env, pins.as_ref())?;
        pinned.retain_used(&used);
        let cg = self.d.caps.cgroup.prepare(plan.cgroup.as_ref(), &self.s.id, argv, &env)?;
        let argv = cg.argv;
        let mut cmd = Command::new(&argv[0]);
        cmd.args(&argv[1..])
            .env_clear()
            .envs(&env)
            .envs(cg.env.iter().cloned())
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(false);
        #[cfg(unix)]
        {
            cmd.process_group(0);
            crate::cgroup::join_pre_exec(&mut cmd, cg.procs.as_deref());
            isolation::apply_pre_exec(&mut cmd, &plan);
        }
        pinned.keep_in_child(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                D::not_found()
            } else {
                RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot start {}: {e}", D::NAME))
            }
        })?;
        self.gen += 1;
        let gen = self.gen;
        let pid = child.id().unwrap_or(0);
        let stdin = child.stdin.take().map(|w| spawn_stdin_writer(w, self.s.id.clone(), D::NAME));
        let log_path = dir.join(format!("{}.ndjson", D::NAME));
        let reader = spawn_stdout_reader(child.stdout.take(), log_path, self.stdout_tx.clone(), gen, D::NAME);
        let err_task = spawn_stderr_reader(child.stderr.take(), dir.join("stderr.log"), self.stderr.clone());
        spawn_exit_watch(child, reader, err_task, self.stdout_tx.clone(), gen);
        self.proc = Some(Proc { pid, stdin, _credentials: credentials });
        {
            let mut st = self.s.lock();
            st.info.pid = Some(pid);
            if emit_lifecycle {
                self.d.set_lifecycle(&self.s, &mut st, Lifecycle::Running);
            }
            self.s.persist_locked(&st);
            drop(st);
        }
        D::after_spawn(self);
        Ok(())
    }
}

#[derive(Default)]
struct ConfigAccess {
    binds: Vec<(PathBuf, PathBuf)>,
    read_only: Vec<PathBuf>,
    credentials: Option<CredentialLink>,
}

fn config_access(
    config: Option<&ConfigFolder>,
    plan: &Plan,
    dir: &Path,
    explicit: &[PathBuf],
    helpers: &mut Helpers,
    check: impl Fn(&[PathBuf]) -> RpcResult<Vec<(PathBuf, PathBuf)>>,
) -> RpcResult<ConfigAccess> {
    let Some(config) = config else { return Ok(ConfigAccess::default()) };
    if plan.uid.is_some() || plan.sandbox_name() == "none" {
        helpers.file_binds = config.home_file().map(Path::to_path_buf).into_iter().collect();
        return Ok(ConfigAccess { binds: check(&config.paths())?, ..Default::default() });
    }
    config.prepare_host().unwrap_or_else(|e| tracing::warn!(error = %e, "the CLI's config folder could not be prepared"));
    let checked = check(&config.paths())?;
    if plan.bwrap.is_some() {
        let own = config
            .session_config(&checked, &dir.join("config"), isolation::own_uid())
            .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot prepare the session's config folder: {e}")))?;
        let credentials;
        (helpers.config, credentials) = own.unzip();
        return Ok(ConfigAccess { credentials, ..Default::default() });
    }
    let readable: Vec<PathBuf> = isolation::seatbelt_config_binds(checked, explicit)?.into_iter().map(|(dest, _)| dest).collect();
    let access = config.seatbelt_access();
    let binds = if readable.contains(&access.root) { isolation::seatbelt_config_binds(check(&access.writable)?, &[])? } else { Vec::new() };
    helpers.file_binds.clone_from(&access.files);
    helpers.seatbelt_config = Some(access);
    Ok(ConfigAccess { binds, read_only: readable, credentials: None })
}

const LOG_ROTATE_CHECK_BYTES: u64 = 1024 * 1024;

struct CappedLog {
    path: PathBuf,
    file: Option<std::fs::File>,
    since_check: u64,
}

impl CappedLog {
    fn open(path: PathBuf) -> Self {
        let file = store::open_append(&path, 0o600).ok();
        Self { path, file, since_check: 0 }
    }

    fn write(&mut self, bytes: &[u8]) {
        use std::io::Write;
        let Some(f) = self.file.as_mut() else { return };
        let _ = f.write_all(bytes);
        self.since_check += bytes.len() as u64;
        if self.since_check > LOG_ROTATE_CHECK_BYTES {
            self.since_check = 0;
            self.rotate_if_needed();
        }
    }

    fn rotate_if_needed(&mut self) {
        let Some(f) = self.file.as_ref() else { return };
        let Ok(own) = f.metadata() else { return };
        if !self.path_is_own_file(&own) {
            self.file = store::open_append(&self.path, 0o600).ok();
            return;
        }
        if own.len() > LOG_MAX {
            let _ = store::rotate_if_larger(&self.path, LOG_MAX);
            self.file = store::open_append(&self.path, 0o600).ok();
        }
    }

    #[cfg(unix)]
    fn path_is_own_file(&self, own: &std::fs::Metadata) -> bool {
        use std::os::unix::fs::MetadataExt;
        std::fs::symlink_metadata(&self.path).is_ok_and(|m| m.dev() == own.dev() && m.ino() == own.ino())
    }

    #[cfg(not(unix))]
    fn path_is_own_file(&self, _own: &std::fs::Metadata) -> bool {
        true
    }
}

fn spawn_stdin_writer(mut stdin: ChildStdin, session: String, name: &'static str) -> mpsc::UnboundedSender<String> {
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        while let Some(line) = rx.recv().await {
            if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                tracing::warn!(session = %session, "writing to {name} stdin failed");
                return;
            }
        }
    });
    tx
}

fn spawn_stdout_reader(stdout: Option<ChildStdout>, log_path: PathBuf, tx: mpsc::Sender<ProcMsg>, gen: u64, name: &'static str) -> JoinHandle<()> {
    tokio::spawn(async move {
        let Some(out) = stdout else { return };
        let mut lines = LineReader::new(BufReader::new(out), MAX_STDOUT_LINE);
        let mut log = CappedLog::open(log_path);
        loop {
            match lines.next_line().await {
                Ok(Some(l)) => {
                    let text = String::from_utf8_lossy(&l).into_owned();
                    log.write(text.as_bytes());
                    log.write(b"\n");
                    if tx.send(ProcMsg::Line(gen, text)).await.is_err() {
                        return;
                    }
                }
                Ok(None) | Err(FrameError::Io(_)) => return,
                Err(FrameError::TooLong(_)) => tracing::warn!("{name} stdout line too long, skipped"),
            }
        }
    })
}

fn spawn_stderr_reader(stderr: Option<ChildStderr>, err_path: PathBuf, ring: Arc<Mutex<VecDeque<u8>>>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let Some(mut err) = stderr else { return };
        let mut log = CappedLog::open(err_path);
        let mut buf = vec![0u8; 8192];
        loop {
            match err.read(&mut buf).await {
                Ok(0) | Err(_) => return,
                Ok(n) => {
                    log.write(&buf[..n]);
                    let mut r = ring.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                    r.extend(&buf[..n]);
                    while r.len() > STDERR_RING {
                        r.pop_front();
                    }
                    drop(r);
                }
            }
        }
    })
}

fn spawn_exit_watch(mut child: Child, reader: JoinHandle<()>, err_task: JoinHandle<()>, tx: mpsc::Sender<ProcMsg>, gen: u64) {
    tokio::spawn(async move {
        let _ = reader.await;
        let status = child.wait().await;
        let _ = tokio::time::timeout(Duration::from_secs(2), err_task).await;
        let (code, signal) = match status {
            Ok(s) => {
                #[cfg(unix)]
                {
                    use std::os::unix::process::ExitStatusExt;
                    (s.code(), s.signal().map(|n| format!("SIG{n}")))
                }
                #[cfg(not(unix))]
                {
                    (s.code(), None)
                }
            }
            Err(_) => (None, None),
        };
        let _ = tx.send(ProcMsg::Exit(gen, code, signal)).await;
    });
}

#[cfg(test)]
mod capped_log_tests {
    use super::*;

    #[test]
    fn a_flooded_log_is_rotated_and_stays_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stderr.log");
        let mut log = CappedLog::open(path.clone());
        let chunk = vec![b'y'; 64 * 1024];
        let total = LOG_MAX * 3;
        let mut written = 0;
        while written < total {
            log.write(&chunk);
            written += chunk.len() as u64;
        }
        let current = std::fs::metadata(&path).unwrap().len();
        let old = std::fs::metadata(dir.path().join("stderr.log.1")).unwrap().len();
        assert!(current <= LOG_MAX + LOG_ROTATE_CHECK_BYTES + chunk.len() as u64, "current log {current}");
        assert!(old <= LOG_MAX + LOG_ROTATE_CHECK_BYTES + chunk.len() as u64, "rotated log {old}");
    }

    #[test]
    fn two_writers_on_one_log_stay_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stderr.log");
        let mut a = CappedLog::open(path.clone());
        let mut b = CappedLog::open(path);
        let chunk = vec![b'y'; 64 * 1024];
        let mut written = 0;
        while written < LOG_MAX * 6 {
            a.write(&chunk);
            b.write(&chunk);
            written += 2 * chunk.len() as u64;
        }
        let limit = LOG_MAX + 2 * (LOG_ROTATE_CHECK_BYTES + chunk.len() as u64);
        for log in [&a, &b] {
            let len = log.file.as_ref().unwrap().metadata().unwrap().len();
            assert!(len <= limit, "a writer's file grew to {len}");
        }
        let on_disk: u64 = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().metadata().unwrap().len()).sum();
        assert!(on_disk <= 2 * limit, "files on disk {on_disk}");
    }
}
