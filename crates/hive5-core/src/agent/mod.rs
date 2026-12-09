//! Agent sessions: one long-lived `claude -p --input-format stream-json` process per session,
//! driven by an actor task (docs/HIVE5-CORE.md §6). The actor owns the process and the turn
//! state; the daemon holds the shared session state (status, approvals).

pub mod codex;
pub mod codex_events;
pub mod input;
pub mod mapper;
pub mod policy;

use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;

use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation;
use crate::permission;
use crate::rpc::framing::{FrameError, LineReader};
use crate::session::{QueuedSend, Session, MAX_QUEUE};
use crate::store;
use crate::types::*;
use crate::util::{now_iso, tail_utf8, uuid};

use mapper::{CliResult, Mapper};

const STDERR_RING: usize = 64 * 1024;
const CLAUDE_LOG_MAX: u64 = 20 * 1024 * 1024;
const MAX_STDOUT_LINE: usize = 64 * 1024 * 1024;
const LONG_PROMPT: usize = 64 * 1024;
const INTERRUPT_SIGINT_AFTER: Duration = Duration::from_secs(5);
const INTERRUPT_KILL_AFTER: Duration = Duration::from_secs(15);
const KILL_GRACE: Duration = Duration::from_secs(5);
/// seccomp profile of Claude sessions under bwrap (§9.8): no mounts, no nested sandbox
const PROFILE: crate::seccomp::Profile = crate::seccomp::Profile::Strict;

/// `AgentSessionSpec.provider` of Codex sessions (absent / `claude` = Claude Code CLI)
pub const PROVIDER_CODEX: &str = "codex";

enum Cmd {
    StartTurn { text: String, mode: String, attachments: Vec<AttachmentInput>, reply: oneshot::Sender<RpcResult<u32>> },
    Send { text: String, mode: SendMode, attachments: Vec<AttachmentInput>, reply: oneshot::Sender<RpcResult<(Option<u32>, bool)>> },
    Interrupt { reply: oneshot::Sender<()> },
    Kill { signal: &'static str, reply: oneshot::Sender<()> },
    Suspend { reply: oneshot::Sender<()> },
}

/// Handle to a session's actor.
#[derive(Clone)]
pub struct AgentHandle {
    tx: mpsc::UnboundedSender<Cmd>,
}

impl AgentHandle {
    pub async fn start_turn(&self, text: String, mode: &str, attachments: Vec<AttachmentInput>) -> RpcResult<u32> {
        let (reply, rx) = oneshot::channel();
        self.tx.send(Cmd::StartTurn { text, mode: mode.to_string(), attachments, reply }).map_err(|_| gone())?;
        rx.await.map_err(|_| gone())?
    }

    pub async fn send(&self, text: String, mode: SendMode, attachments: Vec<AttachmentInput>) -> RpcResult<(Option<u32>, bool)> {
        let (reply, rx) = oneshot::channel();
        self.tx.send(Cmd::Send { text, mode, attachments, reply }).map_err(|_| gone())?;
        rx.await.map_err(|_| gone())?
    }

    pub async fn interrupt(&self, _reason: Option<String>) {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(Cmd::Interrupt { reply }).is_ok() {
            let _ = rx.await;
        }
    }

    pub async fn kill(&self, signal: &'static str) {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(Cmd::Kill { signal, reply }).is_ok() {
            let _ = rx.await;
        }
    }

    pub async fn suspend(&self) {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(Cmd::Suspend { reply }).is_ok() {
            let _ = tokio::time::timeout(Duration::from_secs(15), rx).await;
        }
    }
}

fn gone() -> RpcError {
    RpcError::invalid_state(ErrorReason::SessionExited, "The session has exited")
}

enum ProcMsg {
    Line(u64, String),
    Exit(u64, Option<i32>, Option<String>),
}

struct Proc {
    pid: u32,
    stdin: Option<ChildStdin>,
}

struct Turn {
    number: u32,
    initial_uuid: String,
    unacked: HashSet<String>,
    interrupt_at: Option<Instant>,
    sigint_sent: bool,
    usage: Option<TokenUsage>,
    last: Option<CliResult>,
    /// the turn's input, sent again when the CLI could not resume the session (PLQ-622)
    content: Vec<serde_json::Value>,
    /// already started over in a new session once
    fresh_retry: bool,
}

/// What the Claude CLI prints when `--resume` names a session it does not have (another device or
/// account, an expired or deleted session); the process exits before it answers.
const RESUME_MISSING: &str = "No conversation found with session ID";

/// PLQ-622: the CLI exited because the session to resume is not there.
fn resume_missing(stderr_tail: &str) -> bool {
    stderr_tail.contains(RESUME_MISSING)
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Stopping {
    No,
    /// idle timeout: exit → lifecycle suspended
    Idle,
    /// daemon shutdown: keep state as is for recovery
    Shutdown,
    /// session.kill
    Kill,
}

struct Actor {
    d: Arc<Daemon>,
    s: Arc<Session>,
    rx: mpsc::UnboundedReceiver<Cmd>,
    proc_tx: mpsc::UnboundedSender<ProcMsg>,
    proc_rx: mpsc::UnboundedReceiver<ProcMsg>,
    proc: Option<Proc>,
    gen: u64,
    turn: Option<Turn>,
    mapper: Mapper,
    idle_at: Option<Instant>,
    stopping: Stopping,
    force_kill_at: Option<Instant>,
    waiters: Vec<oneshot::Sender<()>>,
    stderr: Arc<Mutex<VecDeque<u8>>>,
    permission_socket: PathBuf,
    permission_task: Option<tokio::task::JoinHandle<()>>,
    /// queued message to start as the next turn (set when a turn finishes)
    pending_start: Option<QueuedSend>,
    /// the running process was started with `--resume` (PLQ-622)
    resumed: bool,
}

/// Create the runtime of an agent session: permission socket + actor. With `spawn_now` the
/// claude process is started before returning (spawn errors are returned).
pub async fn create(d: Arc<Daemon>, s: Arc<Session>, spawn_now: bool) -> RpcResult<AgentHandle> {
    // PLQ-427: Codex sessions are driven through `codex app-server` (§6.7)
    let provider = s.lock().private.agent_spec.as_ref().and_then(|a| a.provider.clone());
    if provider.as_deref() == Some(PROVIDER_CODEX) {
        return codex::create(d, s, spawn_now).await;
    }
    let (tx, rx) = mpsc::unbounded_channel();
    let (proc_tx, proc_rx) = mpsc::unbounded_channel();
    let uid = s.lock().private.plan.uid;
    let (sock_path, task) = permission::serve_session(d.clone(), &s, uid)
        .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot create the approval socket: {e}")))?;
    let claude_session = s.lock().info.agent.as_ref().and_then(|a| a.claude_session_id.clone());
    let mut actor = Actor {
        d,
        s,
        rx,
        proc_tx,
        proc_rx,
        proc: None,
        gen: 0,
        turn: None,
        mapper: Mapper::new(claude_session),
        idle_at: None,
        stopping: Stopping::No,
        force_kill_at: None,
        waiters: Vec::new(),
        stderr: Arc::new(Mutex::new(VecDeque::new())),
        permission_socket: sock_path,
        permission_task: Some(task),
        pending_start: None,
        resumed: false,
    };
    if spawn_now {
        if let Err(e) = actor.spawn(false) {
            if let Some(t) = actor.permission_task.take() {
                t.abort();
            }
            return Err(e);
        }
        actor.arm_idle();
    }
    tokio::spawn(actor.run());
    Ok(AgentHandle { tx })
}

/// After a daemon crash an orphaned claude may still run: terminate it when it is clearly ours.
pub fn kill_stale_process(pid: u32) {
    #[cfg(target_os = "linux")]
    {
        let cmdline = std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
        let text = String::from_utf8_lossy(&cmdline);
        if text.contains("stream-json") && text.contains("mcp__hive5_core__approve") {
            signal_group(pid, "TERM");
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = pid;
}

fn signal_group(pid: u32, sig: &str) {
    #[cfg(unix)]
    {
        use nix::sys::signal::{killpg, Signal};
        let s = match sig {
            "KILL" => Signal::SIGKILL,
            "INT" => Signal::SIGINT,
            _ => Signal::SIGTERM,
        };
        let _ = killpg(nix::unistd::Pid::from_raw(pid as i32), s);
    }
    #[cfg(not(unix))]
    let _ = (pid, sig);
}

impl Actor {
    async fn run(mut self) {
        loop {
            while self.turn.is_none() {
                let Some(q) = self.pending_start.take() else { break };
                if let Err(e) = self.start_turn(q.text, q.mode.as_str(), q.attachments).await {
                    tracing::warn!(session = %self.s.id, error = %e, "queued turn could not start");
                }
            }
            let deadline = self.next_deadline();
            tokio::select! {
                cmd = self.rx.recv() => {
                    match cmd {
                        Some(c) => self.on_cmd(c).await,
                        None => break,
                    }
                }
                Some(msg) = self.proc_rx.recv() => {
                    self.on_proc(msg).await;
                }
                _ = sleep_until_opt(deadline) => {
                    self.on_deadline();
                }
            }
            if self.finished() {
                break;
            }
        }
        if let Some(t) = self.permission_task.take() {
            t.abort();
        }
        let _ = std::fs::remove_file(&self.permission_socket);
        for w in self.waiters.drain(..) {
            let _ = w.send(());
        }
    }

    fn finished(&self) -> bool {
        matches!(self.stopping, Stopping::Kill | Stopping::Shutdown) && self.proc.is_none()
    }

    fn next_deadline(&self) -> Option<Instant> {
        let mut ds: Vec<Instant> = vec![];
        if let Some(i) = self.idle_at {
            ds.push(i);
        }
        if let Some(i) = self.force_kill_at {
            ds.push(i);
        }
        if let Some(t) = &self.turn {
            if let Some(at) = t.interrupt_at {
                ds.push(if t.sigint_sent { at + INTERRUPT_KILL_AFTER } else { at + INTERRUPT_SIGINT_AFTER });
            }
        }
        ds.into_iter().min()
    }

    fn on_deadline(&mut self) {
        let now = Instant::now();
        if self.force_kill_at.is_some_and(|t| t <= now) {
            self.force_kill_at = None;
            if let Some(p) = &self.proc {
                signal_group(p.pid, "KILL");
            }
        }
        if self.idle_at.is_some_and(|t| t <= now) {
            self.idle_at = None;
            let queue_empty = self.s.lock().private.queue.is_empty();
            if self.turn.is_none() && self.proc.is_some() && queue_empty && self.stopping == Stopping::No {
                tracing::debug!(session = %self.s.id, "idle timeout: suspending claude");
                self.stopping = Stopping::Idle;
                self.stop_process("TERM");
            }
        }
        let pid = self.proc.as_ref().map(|p| p.pid);
        if let Some(t) = self.turn.as_mut() {
            if let Some(at) = t.interrupt_at {
                if !t.sigint_sent && now >= at + INTERRUPT_SIGINT_AFTER {
                    t.sigint_sent = true;
                    if let Some(pid) = pid {
                        signal_group(pid, "INT");
                    }
                } else if t.sigint_sent && now >= at + INTERRUPT_KILL_AFTER {
                    t.interrupt_at = None;
                    if let Some(pid) = pid {
                        signal_group(pid, "KILL");
                    }
                }
            }
        }
    }

    fn arm_idle(&mut self) {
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
                    self.enqueue(QueuedSend { text, mode: SendMode::Queue, attachments }, false).map(|_| 0)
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
                self.kill(signal).await;
                if self.proc.is_some() {
                    self.waiters.push(reply);
                } else {
                    let _ = reply.send(());
                }
            }
            Cmd::Suspend { reply } => {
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
                    self.stop_process("TERM");
                    self.waiters.push(reply);
                } else {
                    let _ = reply.send(());
                }
            }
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
                let cwd = PathBuf::from(self.s.lock().info.cwd.clone());
                let d = self.d.clone();
                let content = input::user_content(&text, &attachments, &cwd, turn, &|p| d.attachment_allowed(p))?;
                let id = uuid();
                let line = input::user_message_line(content, &id, self.mapper.claude_session_id.as_deref());
                if let Some(t) = self.turn.as_mut() {
                    t.unacked.insert(id);
                }
                self.write_stdin(&line).await;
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

    fn enqueue(&mut self, q: QueuedSend, front: bool) -> RpcResult<()> {
        let mut st = self.s.lock();
        if st.private.queue.len() >= MAX_QUEUE {
            return Err(RpcError::limit(ErrorReason::QueueFull, "The message queue is full (max. 32)"));
        }
        if front {
            st.private.queue.push_front(q);
        } else {
            st.private.queue.push_back(q);
        }
        let n = st.private.queue.len() as u32;
        if let Some(a) = st.info.agent.as_mut() {
            a.queued = n;
        }
        self.s.persist_locked(&st);
        Ok(())
    }

    async fn start_turn(&mut self, text: String, mode: &str, attachments: Vec<AttachmentInput>) -> RpcResult<u32> {
        self.idle_at = None;
        let (cwd, number) = {
            let st = self.s.lock();
            (PathBuf::from(&st.info.cwd), st.info.agent.as_ref().map(|a| a.turns + 1).unwrap_or(1))
        };
        let d = self.d.clone();
        let content = input::user_content(&text, &attachments, &cwd, number, &|p| d.attachment_allowed(p))?;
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
        }
        let id = uuid();
        self.turn = Some(Turn {
            number,
            initial_uuid: id.clone(),
            unacked: HashSet::from([id.clone()]),
            interrupt_at: None,
            sigint_sent: false,
            usage: None,
            last: None,
            content: content.clone(),
            fresh_retry: false,
        });
        self.mapper.reset_turn();
        if self.proc.is_none() {
            if let Err(e) = self.spawn(true) {
                self.finish_turn("failed", None, Some(e.message.clone()));
                return Ok(number);
            }
        }
        let line = input::user_message_line(content, &id, self.mapper.claude_session_id.as_deref());
        self.write_stdin(&line).await;
        Ok(number)
    }

    async fn write_stdin(&mut self, line: &str) {
        let Some(p) = self.proc.as_mut() else { return };
        let Some(stdin) = p.stdin.as_mut() else { return };
        let ok = stdin.write_all(line.as_bytes()).await.is_ok() && stdin.flush().await.is_ok();
        if !ok {
            tracing::warn!(session = %self.s.id, "writing to claude stdin failed");
            // the exit message follows from the waiter
        }
    }

    async fn interrupt(&mut self) {
        let Some(t) = self.turn.as_mut() else { return };
        if t.interrupt_at.is_some() {
            return;
        }
        t.interrupt_at = Some(Instant::now());
        self.mapper.interrupting = true;
        {
            let mut st = self.s.lock();
            self.d.cancel_approvals(&self.s, &mut st, "Turn interrupted");
            self.s.persist_locked(&st);
        }
        if self.proc.is_none() {
            self.finish_turn("cancelled", None, Some("Cancelled".into()));
            return;
        }
        let line = input::interrupt_line(&uuid());
        self.write_stdin(&line).await;
    }

    async fn kill(&mut self, signal: &'static str) {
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
            self.finish_turn("cancelled", None, Some("Session ended".into()));
        }
        {
            let mut st = self.s.lock();
            if st.info.lifecycle != Lifecycle::Exited {
                self.d.set_lifecycle(&self.s, &mut st, Lifecycle::Exited);
                st.info.ended_at = Some(now_iso());
                self.d.emit(&self.s, &mut st, "session.exited", json!({"exitCode": null, "signal": signal, "reason": "killed"}));
                if matches!(st.info.status, SessionStatus::Working | SessionStatus::Blocked) {
                    self.d.set_status(&self.s, &mut st, SessionStatus::Idle, Some("killed".into()));
                }
            }
            self.s.persist_locked(&st);
        }
        self.stop_process(signal);
    }

    /// Close stdin and signal the process group; KILL after the grace period.
    fn stop_process(&mut self, signal: &str) {
        if let Some(p) = self.proc.as_mut() {
            p.stdin = None;
            signal_group(p.pid, signal);
            self.force_kill_at = Some(Instant::now() + KILL_GRACE);
        }
    }

    async fn on_proc(&mut self, msg: ProcMsg) {
        match msg {
            ProcMsg::Line(gen, line) if gen == self.gen => self.on_line(&line),
            ProcMsg::Exit(gen, code, signal) if gen == self.gen => self.on_exit(code, signal).await,
            _ => {}
        }
    }

    fn on_line(&mut self, line: &str) {
        let mapped = self.mapper.map_line(line);
        let mut st = self.s.lock();
        if let Some(sid) = mapped.claude_session {
            if let Some(a) = st.info.agent.as_mut() {
                a.claude_session_id = Some(sid.clone());
            }
            self.d.emit(&self.s, &mut st, "agent.claude_session", json!({"claudeSessionId": sid}));
            self.s.persist_locked(&st);
        }
        if let (Some(ack), Some(t)) = (mapped.replay_ack, self.turn.as_mut()) {
            t.unacked.remove(&ack);
        }
        if let Some(t) = &self.turn {
            let n = t.number;
            for ev in &mapped.events {
                self.d.emit(&self.s, &mut st, "agent.event", json!({"turn": n, "event": ev}));
            }
        }
        drop(st);
        if let Some(res) = mapped.result {
            self.on_result(res);
        }
    }

    fn on_result(&mut self, res: CliResult) {
        let Some(t) = self.turn.as_mut() else { return };
        t.usage = Some(match &t.usage {
            Some(u) => u.add(&res.usage),
            None => res.usage.clone(),
        });
        let initial = t.initial_uuid.clone();
        t.unacked.remove(&initial);
        let interrupted = t.interrupt_at.is_some();
        let pending_steers = !t.unacked.is_empty();
        t.last = Some(res.clone());
        self.mapper.reset_turn();
        if interrupted {
            self.finish_turn("cancelled", None, Some("Cancelled".into()));
        } else if pending_steers {
            // steered messages arrived after the CLI finished this step: it continues with them
        } else if res.ok {
            self.finish_turn("succeeded", res.result.clone(), None);
        } else {
            self.finish_turn("failed", None, res.error.clone());
        }
    }

    async fn on_exit(&mut self, code: Option<i32>, signal: Option<String>) {
        self.proc = None;
        self.force_kill_at = None;
        let stopping = self.stopping;
        match stopping {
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
        if self.start_fresh_after_missing_resume().await {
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
                self.finish_turn("cancelled", None, Some("Cancelled".into()));
            } else {
                let code_s = code.map(|c| c.to_string()).or(signal.clone()).unwrap_or_else(|| "?".into());
                let tail = {
                    let ring = self.stderr.lock().unwrap_or_else(|e| e.into_inner());
                    let bytes: Vec<u8> = ring.iter().copied().collect();
                    tail_utf8(&bytes, 2000)
                };
                let last_lines: Vec<&str> = tail.lines().rev().take(5).collect::<Vec<_>>().into_iter().rev().collect();
                let mut msg = format!("The Claude process exited unexpectedly (code {code_s})");
                if !last_lines.is_empty() {
                    msg.push_str(": ");
                    msg.push_str(&last_lines.join("\n"));
                }
                self.finish_turn("failed", None, Some(msg));
            }
        } else if code.is_some_and(|c| c != 0) || signal.is_some() {
            let mut st = self.s.lock();
            let code_s = code.map(|c| c.to_string()).or(signal).unwrap_or_default();
            self.d.set_status(&self.s, &mut st, SessionStatus::Error, Some(format!("The Claude process exited unexpectedly (code {code_s})")));
            self.s.persist_locked(&st);
        }
    }

    /**
     * PLQ-622: the CLI could not resume the session (`--resume` named one this device or account
     * does not have, or one that expired) and exited before it answered. Like Codex
     * (`thread/resume`), the turn goes on in a new session: the session id is forgotten, the CLI
     * starts without `--resume` and gets the same input, once per turn. The new session id reaches
     * the server as usual (`agent.claude_session`, `agent.turn.finished`). False: not that case.
     */
    async fn start_fresh_after_missing_resume(&mut self) -> bool {
        let resumed = std::mem::replace(&mut self.resumed, false);
        let Some(t) = self.turn.as_ref() else { return false };
        if !resumed || t.fresh_retry || t.interrupt_at.is_some() || t.last.is_some() {
            return false;
        }
        let tail = {
            let ring = self.stderr.lock().unwrap_or_else(|e| e.into_inner());
            let bytes: Vec<u8> = ring.iter().copied().collect();
            tail_utf8(&bytes, 2000)
        };
        if !resume_missing(&tail) {
            return false;
        }
        let Some(t) = self.turn.as_mut() else { return false };
        t.fresh_retry = true;
        let (number, uuid, content) = (t.number, t.initial_uuid.clone(), t.content.clone());
        tracing::info!(session = %self.s.id, "claude could not resume the session, starting a new one");
        self.stderr.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.mapper = Mapper::new(None);
        {
            let mut st = self.s.lock();
            if let Some(a) = st.info.agent.as_mut() {
                a.claude_session_id = None;
            }
            let notice = AgentEvent::Thinking { text: "The earlier Claude conversation is not available on this device; continuing in a new session.".into() };
            self.d.emit(&self.s, &mut st, "agent.event", json!({"turn": number, "event": notice}));
            self.s.persist_locked(&st);
        }
        if let Err(e) = self.spawn(true) {
            self.finish_turn("failed", None, Some(e.message.clone()));
            return true;
        }
        let line = input::user_message_line(content, &uuid, None);
        self.write_stdin(&line).await;
        true
    }

    /// End the running turn, then start the next queued message (or settle the status).
    fn finish_turn(&mut self, status: &str, result: Option<String>, error: Option<String>) {
        let Some(t) = self.turn.take() else { return };
        self.d.refresh_config_dir(&self.s);
        let usage = t.usage.clone();
        let next = {
            let mut st = self.s.lock();
            self.d.cancel_approvals(&self.s, &mut st, "Turn interrupted");
            let csid = self.mapper.claude_session_id.clone().or_else(|| st.info.agent.as_ref().and_then(|a| a.claude_session_id.clone()));
            if let Some(a) = st.info.agent.as_mut() {
                a.turn_in_progress = false;
                a.last_result = result.clone();
                a.last_error = error.clone();
                if usage.is_some() {
                    a.usage = usage.clone();
                }
            }
            st.private.current_input = None;
            self.d.emit(
                &self.s,
                &mut st,
                "agent.turn.finished",
                json!({"turn": t.number, "status": status, "result": result, "error": error, "usage": usage, "claudeSessionId": csid}),
            );
            let next = if status == "interrupted" || self.stopping == Stopping::Kill || st.info.lifecycle == Lifecycle::Exited {
                None
            } else {
                st.private.queue.pop_front()
            };
            let n = st.private.queue.len() as u32;
            if let Some(a) = st.info.agent.as_mut() {
                a.queued = n;
            }
            if next.is_none() && st.info.lifecycle != Lifecycle::Exited {
                match status {
                    "succeeded" => self.d.set_status(&self.s, &mut st, SessionStatus::Done, None),
                    "cancelled" => self.d.set_status(&self.s, &mut st, SessionStatus::Idle, Some("interrupted".into())),
                    _ => self.d.set_status(&self.s, &mut st, SessionStatus::Error, error.clone()),
                }
            }
            self.s.persist_locked(&st);
            next
        };
        match next {
            Some(q) => self.pending_start = Some(q),
            None => self.arm_idle(),
        }
    }

    fn spawn(&mut self, emit_lifecycle: bool) -> RpcResult<()> {
        let (spec, env, plan, cwd, model, resume, permission_mode) = {
            let st = self.s.lock();
            let spec = st.private.agent_spec.clone().ok_or_else(|| RpcError::internal("missing agent spec"))?;
            let a = st.info.agent.clone().ok_or_else(|| RpcError::internal("missing agent data"))?;
            (
                spec,
                st.private.env.clone(),
                st.private.plan.clone(),
                PathBuf::from(&st.info.cwd),
                a.model,
                a.claude_session_id.or(self.mapper.claude_session_id.clone()),
                a.permission_mode,
            )
        };
        isolation::require_dropped_uid(&self.d.caps, &plan, crate::types::SessionKind::Agent)?;
        let program = self.d.cfg.claude_program();
        // the daemon's own PATH chooses the binary (never the client's request env)
        let resolved = isolation::resolve_program(&program, self.d.daemon_env.get("PATH").map(String::as_str))
            .ok_or_else(|| RpcError::spawn_failed(ErrorReason::ClaudeNotFound, "Claude Code CLI (claude) not found: install it"))?;
        // files the session process reads: its exchange dir (run-as) or the session dir
        let dir = self.d.exchange_dir(&self.s);
        let write_shared = |path: &Path, bytes: &[u8]| -> RpcResult<()> {
            let mode = if plan.uid.is_some() { 0o640 } else { 0o600 };
            store::write_atomic(path, bytes, mode).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.to_string()))?;
            #[cfg(unix)]
            if let Some(gid) = plan.gid {
                nix::unistd::chown(path, None, Some(nix::unistd::Gid::from_raw(gid)))
                    .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.to_string()))?;
            }
            Ok(())
        };
        let mut servers = serde_json::Map::new();
        for (k, v) in spec.mcp_servers.clone().unwrap_or_default() {
            servers.insert(k, v);
        }
        servers.insert(
            policy::PERMISSION_SERVER.into(),
            json!({"type": "stdio", "command": self.d.self_exe, "args": ["mcp-permission", "--socket", self.permission_socket]}),
        );
        let mcp_path = dir.join("mcp.json");
        let mut mcp_bytes = serde_json::to_vec_pretty(&json!({"mcpServers": servers})).map_err(|e| RpcError::internal(e.to_string()))?;
        mcp_bytes.push(b'\n');
        write_shared(&mcp_path, &mcp_bytes)?;

        let mut args: Vec<String> = vec![
            "-p".into(),
            "--verbose".into(),
            "--output-format".into(),
            "stream-json".into(),
            "--input-format".into(),
            "stream-json".into(),
            "--include-partial-messages".into(),
            "--replay-user-messages".into(),
        ];
        if let Some(m) = model.filter(|m| !m.is_empty()) {
            args.extend(["--model".into(), m]);
        }
        if let Some(sp) = spec.system_prompt.as_ref().filter(|s| !s.is_empty()) {
            let replace = spec.system_prompt_mode == Some(SystemPromptMode::Replace);
            if sp.len() > LONG_PROMPT {
                let f = dir.join("prompt.txt");
                write_shared(&f, sp.as_bytes())?;
                args.extend([if replace { "--system-prompt-file" } else { "--append-system-prompt-file" }.into(), f.to_string_lossy().into_owned()]);
            } else {
                args.extend([if replace { "--system-prompt" } else { "--append-system-prompt" }.into(), sp.clone()]);
            }
        }
        self.resumed = false;
        if let Some(r) = resume.filter(|r| !r.is_empty()) {
            args.extend(["--resume".into(), r]);
            self.resumed = true;
        }
        if let Some(n) = spec.max_turns {
            args.extend(["--max-turns".into(), n.to_string()]);
        }
        let sources = spec.setting_sources.clone().unwrap_or_else(|| vec!["user".into()]);
        args.extend(["--setting-sources".into(), sources.join(",")]);
        for d in spec.plugin_dirs.iter().flatten() {
            args.extend(["--plugin-dir".into(), d.clone()]);
        }
        // guard hooks (Hive5 PLAN §15.1 p.4): command hooks of a flag settings file, loaded even
        // with `--setting-sources ""`, so repository settings stay off
        if let Some(g) = spec.guards.as_ref().filter(|g| crate::hook::active(g)) {
            let files =
                crate::hook::HookFiles { config: dir.join("guards.json"), state: dir.join("hooks").join("state.json"), settings: dir.join("settings.json") };
            let mut cfg = serde_json::to_vec(g).map_err(|e| RpcError::internal(e.to_string()))?;
            cfg.push(b'\n');
            write_shared(&files.config, &cfg)?;
            prepare_hooks_dir(&dir.join("hooks"), plan.uid)
                .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot prepare the hooks: {e}")))?;
            let mut settings =
                serde_json::to_vec_pretty(&crate::hook::settings_json(&self.d.self_exe, &files)).map_err(|e| RpcError::internal(e.to_string()))?;
            settings.push(b'\n');
            write_shared(&files.settings, &settings)?;
            args.extend(["--settings".into(), files.settings.to_string_lossy().into_owned()]);
        }
        args.extend(["--mcp-config".into(), mcp_path.to_string_lossy().into_owned(), "--strict-mcp-config".into()]);
        args.extend(["--permission-prompt-tool".into(), policy::PERMISSION_TOOL.into()]);
        let allowed = policy::allowed_tools(spec.allowed_tools.as_deref().unwrap_or(&[]));
        let disallowed = policy::disallowed_tools(permission_mode, spec.disallowed_tools.as_deref().unwrap_or(&[]));
        args.extend(["--allowedTools".into(), allowed.join(",")]);
        args.extend(["--disallowedTools".into(), disallowed.join(",")]);

        let mut argv = vec![resolved.to_string_lossy().into_owned()];
        argv.extend(args);
        let mut binds = vec![dir.clone()];
        if let Some(sock_dir) = self.permission_socket.parent().filter(|p| !dir.starts_with(p) && *p != dir.as_path()) {
            if plan.seatbelt.is_some() {
                // Seatbelt rules take single paths: only this session's socket, not the shared
                // short-socket dir that also holds other sessions' sockets (§9.10)
                binds.push(self.permission_socket.clone());
            } else {
                binds.push(sock_dir.to_path_buf());
            }
        }
        if let Some(c) = &spec.claude_config_dir {
            binds.push(PathBuf::from(c));
        } else if let Some(home) = env.get("HOME") {
            // the CLI's own login lives in ~/.claude / ~/.claude.json
            for p in [".claude", ".claude.json", ".config/claude"] {
                binds.push(PathBuf::from(home).join(p));
            }
        }
        let ro: Vec<PathBuf> = self.d.self_exe.parent().map(PathBuf::from).into_iter().collect();
        let mut helpers = self.d.sandbox_helpers(&self.s.id, PROFILE);
        // Seatbelt (§9.10): Claude Code keeps its login in the macOS login keychain
        helpers.keychain = true;
        let argv = isolation::sandbox_argv(&plan, &cwd, &ro, &binds, &argv, &helpers, &env);
        // cgroup v2 limits (§9.5): a scope wrapper or the session cgroup to join before exec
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
            // before apply_pre_exec: the uid switch would take the right to join away
            crate::cgroup::join_pre_exec(&mut cmd, cg.procs.as_deref());
            isolation::apply_pre_exec(&mut cmd, &plan);
        }
        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                RpcError::spawn_failed(ErrorReason::ClaudeNotFound, "Claude Code CLI (claude) not found: install it")
            } else {
                RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot start claude: {e}"))
            }
        })?;
        self.gen += 1;
        let gen = self.gen;
        let pid = child.id().unwrap_or(0);
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let tx = self.proc_tx.clone();
        let log_path = dir.join("claude.ndjson");
        let reader = tokio::spawn(async move {
            let Some(out) = stdout else { return };
            let mut lines = LineReader::new(BufReader::new(out), MAX_STDOUT_LINE);
            let mut log = store::open_append(&log_path, 0o600).ok();
            let mut written: u64 = 0;
            loop {
                match lines.next_line().await {
                    Ok(Some(l)) => {
                        let text = String::from_utf8_lossy(&l).into_owned();
                        if let Some(f) = log.as_mut() {
                            use std::io::Write;
                            let _ = f.write_all(text.as_bytes()).and_then(|_| f.write_all(b"\n"));
                            written += text.len() as u64 + 1;
                            if written > 1024 * 1024 {
                                written = 0;
                                if store::rotate_if_larger(&log_path, CLAUDE_LOG_MAX).unwrap_or(false) {
                                    log = store::open_append(&log_path, 0o600).ok();
                                }
                            }
                        }
                        if tx.send(ProcMsg::Line(gen, text)).is_err() {
                            return;
                        }
                    }
                    Ok(None) => return,
                    Err(FrameError::TooLong(_)) => tracing::warn!("claude stdout line too long, skipped"),
                    Err(FrameError::Io(_)) => return,
                }
            }
        });
        let ring = self.stderr.clone();
        let err_path = dir.join("stderr.log");
        let err_task = tokio::spawn(async move {
            let Some(mut err) = stderr else { return };
            let mut f = store::open_append(&err_path, 0o600).ok();
            let mut buf = vec![0u8; 8192];
            loop {
                match err.read(&mut buf).await {
                    Ok(0) | Err(_) => return,
                    Ok(n) => {
                        if let Some(f) = f.as_mut() {
                            use std::io::Write;
                            let _ = f.write_all(&buf[..n]);
                        }
                        let mut r = ring.lock().unwrap_or_else(|e| e.into_inner());
                        r.extend(&buf[..n]);
                        while r.len() > STDERR_RING {
                            r.pop_front();
                        }
                    }
                }
            }
        });
        let tx = self.proc_tx.clone();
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
            let _ = tx.send(ProcMsg::Exit(gen, code, signal));
        });
        self.proc = Some(Proc { pid, stdin });
        let mut st = self.s.lock();
        st.info.pid = Some(pid);
        if emit_lifecycle {
            self.d.set_lifecycle(&self.s, &mut st, Lifecycle::Running);
        }
        self.s.persist_locked(&st);
        Ok(())
    }
}

async fn sleep_until_opt(at: Option<Instant>) {
    match at {
        Some(t) => tokio::time::sleep_until(t).await,
        None => std::future::pending::<()>().await,
    }
}

/// `<session dir>/hooks`: the only place the session's hook process writes (its guard state).
/// With a separate uid the dir belongs to that uid (mode 0700); the config next to it does not.
fn prepare_hooks_dir(dir: &Path, uid: Option<u32>) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        if let Some(uid) = uid {
            nix::unistd::chown(dir, Some(nix::unistd::Uid::from_raw(uid)), Some(nix::unistd::Gid::from_raw(uid))).map_err(std::io::Error::from)?;
        }
        store::set_mode(dir, 0o700)?;
    }
    #[cfg(not(unix))]
    let _ = uid;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::resume_missing;

    #[test]
    fn detects_a_session_the_cli_cannot_resume() {
        assert!(resume_missing("Error: No conversation found with session ID: 1f0c-aa\n"));
        assert!(!resume_missing("crashed on purpose"));
        assert!(!resume_missing(""));
    }
}
