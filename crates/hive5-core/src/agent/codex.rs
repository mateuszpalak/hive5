//! Codex agent sessions (docs/HIVE5-CORE.md §6.7): one `codex app-server` process per session,
//! JSON-RPC over stdio. The actor speaks the same commands as the Claude actor (`Cmd`), so the
//! daemon, the runner and the server treat both providers alike. Approvals Codex asks for
//! (commands, file changes, MCP tool calls) go through the daemon's approval flow
//! (`Daemon::permission_request`): an approval is never decided by the daemon in `ask_first`.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;

use super::codex_events::{file_changes, tool_call, CodexMapper};
use super::{input, signal_group, sleep_until_opt, AgentHandle, Cmd};
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation;
use crate::rpc::framing::{FrameError, LineReader};
use crate::session::{ApprovalAnswer, QueuedSend, Session, MAX_QUEUE};
use crate::store;
use crate::types::*;
use crate::util::{now_iso, tail_utf8};

const STDERR_RING: usize = 64 * 1024;
const LOG_MAX: u64 = 20 * 1024 * 1024;
const MAX_STDOUT_LINE: usize = 64 * 1024 * 1024;
/// after `turn/interrupt` Codex should end the turn quickly; then the process group is killed
const INTERRUPT_KILL_AFTER: Duration = Duration::from_secs(10);
const KILL_GRACE: Duration = Duration::from_secs(5);
/// seccomp profile of Codex sessions under bwrap (§9.8): Codex runs every command in its own
/// bubblewrap sandbox, which needs mount and pivot_root
const PROFILE: crate::seccomp::Profile = crate::seccomp::Profile::Nested;
/// Codex features Hive5 switches off: they would act outside the approval model
const FEATURES_OFF: &[&str] = &["hooks", "plugins", "apps", "multi_agent", "browser_use", "computer_use", "image_generation", "in_app_browser"];

/// Claude model ids mean nothing to Codex: such a session uses the account's default model.
pub fn codex_model(model: Option<&str>) -> Option<String> {
    let m = model?.trim();
    if m.is_empty() || m == "default" {
        return None;
    }
    let lower = m.to_ascii_lowercase();
    if ["sonnet", "opus", "haiku", "claude"].iter().any(|p| lower.starts_with(p)) {
        return None;
    }
    Some(m.to_string())
}

/// Hive5 permission mode → Codex `(approvalPolicy, sandbox mode, sandboxPolicy)`, never wider.
/// `full` keeps the network but still asks (`untrusted`): the server allows every request at once
/// unless it hits a stop rule (PLQ-434, D33).
pub fn permission_policy(mode: PermissionMode, cwd: &str) -> (&'static str, &'static str, Value) {
    let ws = |network: bool| json!({"type": "workspaceWrite", "writableRoots": [cwd], "networkAccess": network, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false});
    match mode {
        PermissionMode::ReadOnly => ("never", "read-only", json!({"type": "readOnly", "networkAccess": false})),
        PermissionMode::AskFirst => ("untrusted", "workspace-write", ws(false)),
        PermissionMode::Full => ("untrusted", "workspace-write", ws(true)),
    }
}

/// `codex app-server` arguments. With `own_home` (a per-user CODEX_HOME given by the server) the
/// login is kept in that directory instead of a shared OS keyring.
pub fn app_server_args(own_home: bool) -> Vec<String> {
    let mut a: Vec<String> = vec!["app-server".into(), "--listen".into(), "stdio://".into()];
    if own_home {
        a.extend(["-c".into(), "cli_auth_credentials_store=\"file\"".into()]);
    }
    a.extend(["-c".into(), "web_search=\"disabled\"".into(), "-c".into(), "notify=[]".into()]);
    for f in FEATURES_OFF {
        a.extend(["-c".into(), format!("features.{f}=false")]);
    }
    a
}

/// External MCP servers (the Hive5 run MCP) as thread config; tool calls ask. In `full` only the
/// Hive5 run MCP (`hive`, governed by the run's capabilities) is approved up front; other servers
/// still ask, so the server can apply stop rules (PLQ-434).
pub fn mcp_config(servers: Option<&std::collections::BTreeMap<String, Value>>, mode: PermissionMode) -> Value {
    let mut cfg = serde_json::Map::new();
    for (name, spec) in servers.into_iter().flatten() {
        let approval = if mode == PermissionMode::Full && name == "hive" { "approve" } else { "prompt" };
        let entry = match spec.get("type").and_then(Value::as_str) {
            Some("stdio") => {
                json!({"command": spec.get("command"), "args": spec.get("args").cloned().unwrap_or_else(|| json!([])), "env": spec.get("env").cloned().unwrap_or_else(|| json!({})), "default_tools_approval_mode": approval})
            }
            _ => {
                json!({"url": spec.get("url"), "http_headers": spec.get("headers").cloned().unwrap_or_else(|| json!({})), "default_tools_approval_mode": approval})
            }
        };
        cfg.insert(format!("mcp_servers.{name}"), entry);
    }
    Value::Object(cfg)
}

enum Msg {
    Line(u64, String),
    Exit(u64, Option<i32>, Option<String>),
    /// a message to write to the app-server (an approval answer, the handshake)
    Write(u64, Value),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Pending {
    Initialize,
    Thread,
    TurnStart,
    Other,
}

struct Proc {
    pid: u32,
    stdin: Option<ChildStdin>,
}

struct Turn {
    number: u32,
    /// user input waiting for the thread to be ready
    input: Option<Vec<Value>>,
    interrupt_at: Option<Instant>,
    /// steers that arrived before Codex reported the turn id
    steers: Vec<Vec<Value>>,
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Stopping {
    No,
    Idle,
    Shutdown,
    Kill,
}

struct Actor {
    d: Arc<Daemon>,
    s: Arc<Session>,
    rx: mpsc::UnboundedReceiver<Cmd>,
    tx: mpsc::UnboundedSender<Msg>,
    msg_rx: mpsc::UnboundedReceiver<Msg>,
    proc: Option<Proc>,
    gen: u64,
    next_id: u64,
    pending: HashMap<u64, Pending>,
    /// the thread is started/resumed in the current process
    ready: bool,
    /// the pending thread request is a `thread/resume`
    resuming: bool,
    thread_id: Option<String>,
    turn: Option<Turn>,
    mapper: CodexMapper,
    idle_at: Option<Instant>,
    stopping: Stopping,
    force_kill_at: Option<Instant>,
    waiters: Vec<oneshot::Sender<()>>,
    stderr: Arc<Mutex<VecDeque<u8>>>,
    pending_start: Option<QueuedSend>,
}

pub async fn create(d: Arc<Daemon>, s: Arc<Session>, spawn_now: bool) -> RpcResult<AgentHandle> {
    let (cmd_tx, rx) = mpsc::unbounded_channel();
    let (tx, msg_rx) = mpsc::unbounded_channel();
    let thread_id = s.lock().info.agent.as_ref().and_then(|a| a.claude_session_id.clone());
    let mut actor = Actor {
        d,
        s,
        rx,
        tx,
        msg_rx,
        proc: None,
        gen: 0,
        next_id: 1,
        pending: HashMap::new(),
        ready: false,
        resuming: false,
        thread_id,
        turn: None,
        mapper: CodexMapper::default(),
        idle_at: None,
        stopping: Stopping::No,
        force_kill_at: None,
        waiters: Vec::new(),
        stderr: Arc::new(Mutex::new(VecDeque::new())),
        pending_start: None,
    };
    if spawn_now {
        actor.spawn(false)?;
        actor.arm_idle();
    }
    tokio::spawn(actor.run());
    Ok(AgentHandle { tx: cmd_tx })
}

impl Actor {
    async fn run(mut self) {
        loop {
            while self.turn.is_none() {
                let Some(q) = self.pending_start.take() else { break };
                if let Err(e) = self.start_turn(q.text, q.mode.as_str(), q.attachments).await {
                    tracing::warn!(session = %self.s.id, error = %e, "queued codex turn could not start");
                }
            }
            let deadline = [self.idle_at, self.force_kill_at, self.turn.as_ref().and_then(|t| t.interrupt_at.map(|a| a + INTERRUPT_KILL_AFTER))]
                .into_iter()
                .flatten()
                .min();
            tokio::select! {
                cmd = self.rx.recv() => match cmd {
                    Some(c) => self.on_cmd(c).await,
                    None => break,
                },
                Some(m) = self.msg_rx.recv() => self.on_msg(m).await,
                _ = sleep_until_opt(deadline) => self.on_deadline(),
            }
            if matches!(self.stopping, Stopping::Kill | Stopping::Shutdown) && self.proc.is_none() {
                break;
            }
        }
        for w in self.waiters.drain(..) {
            let _ = w.send(());
        }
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
                self.stopping = Stopping::Idle;
                self.stop_process("TERM");
            }
        }
        let pid = self.proc.as_ref().map(|p| p.pid);
        if let Some(t) = self.turn.as_mut() {
            if t.interrupt_at.is_some_and(|at| now >= at + INTERRUPT_KILL_AFTER) {
                t.interrupt_at = None;
                if let Some(pid) = pid {
                    signal_group(pid, "KILL");
                }
            }
        }
    }

    fn arm_idle(&mut self) {
        let secs = self.s.lock().private.agent_spec.as_ref().and_then(|s| s.idle_timeout_sec).unwrap_or(self.d.cfg.agent_idle_timeout_sec);
        self.idle_at = if secs == 0 { None } else { Some(Instant::now() + Duration::from_secs(secs)) };
    }

    // ---- commands ----------------------------------------------------------------------------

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

    /// Codex `UserInput[]` of a message: text (+ saved attachments listed), images as local files.
    fn user_input(&self, text: &str, attachments: &[AttachmentInput], turn: u32) -> RpcResult<Vec<Value>> {
        let cwd = PathBuf::from(self.s.lock().info.cwd.clone());
        let d = self.d.clone();
        let blocks = input::user_content(text, attachments, &cwd, turn, &|p| d.attachment_allowed(p))?;
        let mut out = Vec::new();
        for b in blocks {
            match b.get("type").and_then(Value::as_str) {
                Some("text") => out.push(json!({"type": "text", "text": b.get("text").cloned().unwrap_or_default(), "text_elements": []})),
                Some("image") => {
                    // Codex takes images as files: save the inline image next to the other attachments
                    let data = b.pointer("/source/data").and_then(Value::as_str).unwrap_or("");
                    let mime = b.pointer("/source/media_type").and_then(Value::as_str).unwrap_or("image/png");
                    use base64::Engine;
                    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) else { continue };
                    let dir = cwd.join(".hive/attachments").join(turn.to_string());
                    std::fs::create_dir_all(&dir).map_err(|e| RpcError::internal(format!("Cannot save the attachment: {e}")))?;
                    let ext = mime.rsplit('/').next().unwrap_or("png");
                    let path = dir.join(format!("obraz-{}.{ext}", out.len()));
                    std::fs::write(&path, bytes).map_err(|e| RpcError::internal(format!("Cannot save the attachment: {e}")))?;
                    out.push(json!({"type": "localImage", "path": path}));
                }
                _ => {}
            }
        }
        Ok(out)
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
                let input = self.user_input(&text, &attachments, turn)?;
                match (self.thread_id.clone(), self.mapper.turn_id.clone()) {
                    (Some(thread), Some(turn_id)) if self.ready => {
                        self.request("turn/steer", json!({"threadId": thread, "input": input, "expectedTurnId": turn_id}), Pending::Other).await;
                    }
                    _ => {
                        if let Some(t) = self.turn.as_mut() {
                            t.steers.push(input);
                        }
                    }
                }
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
        let number = self.s.lock().info.agent.as_ref().map(|a| a.turns + 1).unwrap_or(1);
        let input = self.user_input(&text, &attachments, number)?;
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
        self.mapper.reset_turn();
        self.turn = Some(Turn { number, input: Some(input), interrupt_at: None, steers: Vec::new() });
        if self.proc.is_none() {
            if let Err(e) = self.spawn(true) {
                self.finish_turn("failed", None, Some(e.message.clone()));
                return Ok(number);
            }
        } else if self.ready {
            self.send_turn_start().await;
        }
        Ok(number)
    }

    async fn send_turn_start(&mut self) {
        let Some(input) = self.turn.as_mut().and_then(|t| t.input.take()) else { return };
        let (cwd, mode, model) = {
            let st = self.s.lock();
            let a = st.info.agent.clone();
            (st.info.cwd.clone(), a.as_ref().map(|a| a.permission_mode).unwrap_or_default(), a.and_then(|a| a.model))
        };
        let (approval, _, sandbox_policy) = permission_policy(mode, &cwd);
        let mut params = json!({"threadId": self.thread_id, "input": input, "cwd": cwd, "approvalPolicy": approval, "approvalsReviewer": "user", "sandboxPolicy": sandbox_policy});
        if let Some(m) = codex_model(model.as_deref()) {
            params["model"] = json!(m);
        }
        self.request("turn/start", params, Pending::TurnStart).await;
    }

    async fn request(&mut self, method: &str, params: Value, kind: Pending) {
        let id = self.next_id;
        self.next_id += 1;
        self.pending.insert(id, kind);
        self.write(&json!({"id": id, "method": method, "params": params})).await;
    }

    async fn write(&mut self, msg: &Value) {
        let Some(p) = self.proc.as_mut() else { return };
        let Some(stdin) = p.stdin.as_mut() else { return };
        let mut line = msg.to_string();
        line.push('\n');
        if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
            tracing::warn!(session = %self.s.id, "writing to codex stdin failed");
        }
    }

    async fn interrupt(&mut self) {
        let Some(t) = self.turn.as_mut() else { return };
        if t.interrupt_at.is_some() {
            return;
        }
        t.interrupt_at = Some(Instant::now());
        {
            let mut st = self.s.lock();
            self.d.cancel_approvals(&self.s, &mut st, "Turn interrupted");
            self.s.persist_locked(&st);
        }
        match (self.proc.is_some(), self.thread_id.clone(), self.mapper.turn_id.clone()) {
            (true, Some(thread), Some(turn)) => self.request("turn/interrupt", json!({"threadId": thread, "turnId": turn}), Pending::Other).await,
            (true, _, _) => {} // not started yet: the deadline kills the process
            (false, _, _) => self.finish_turn("cancelled", None, Some("Cancelled".into())),
        }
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

    fn stop_process(&mut self, signal: &str) {
        if let Some(p) = self.proc.as_mut() {
            p.stdin = None;
            signal_group(p.pid, signal);
            self.force_kill_at = Some(Instant::now() + KILL_GRACE);
        }
    }

    // ---- app-server messages -----------------------------------------------------------------

    async fn on_msg(&mut self, m: Msg) {
        match m {
            Msg::Line(gen, line) if gen == self.gen => self.on_line(&line).await,
            Msg::Exit(gen, code, signal) if gen == self.gen => self.on_exit(code, signal),
            Msg::Write(gen, msg) if gen == self.gen => self.write(&msg).await,
            _ => {}
        }
    }

    async fn on_line(&mut self, line: &str) {
        let Ok(msg) = serde_json::from_str::<Value>(line) else { return };
        let method = msg.get("method").and_then(Value::as_str).map(str::to_string);
        let id = msg.get("id").cloned();
        match (method, id) {
            (Some(method), Some(id)) if !id.is_null() => self.on_server_request(&method, id, msg.get("params").cloned().unwrap_or(Value::Null)),
            (Some(method), _) => self.on_notification(&method, msg.get("params").unwrap_or(&Value::Null)),
            (None, Some(id)) => {
                let Some(kind) = id.as_u64().and_then(|i| self.pending.remove(&i)) else { return };
                match msg.get("error") {
                    Some(err) => self.on_error_response(kind, err).await,
                    None => self.on_response(kind, msg.get("result").cloned().unwrap_or(Value::Null)).await,
                }
            }
            _ => {}
        }
    }

    async fn on_response(&mut self, kind: Pending, result: Value) {
        match kind {
            Pending::Initialize => {
                self.write(&json!({"method": "initialized"})).await;
                self.start_thread().await;
            }
            Pending::Thread => {
                let id = result.pointer("/thread/id").and_then(Value::as_str).map(str::to_string);
                let Some(id) = id else {
                    self.fail_startup("Codex returned no thread id".into());
                    return;
                };
                self.ready = true;
                if self.thread_id.as_deref() != Some(id.as_str()) {
                    self.thread_id = Some(id.clone());
                    let mut st = self.s.lock();
                    if let Some(a) = st.info.agent.as_mut() {
                        a.claude_session_id = Some(id.clone());
                    }
                    // the provider session id (Claude session / Codex thread) of the session
                    self.d.emit(&self.s, &mut st, "agent.claude_session", json!({"claudeSessionId": id}));
                    self.s.persist_locked(&st);
                }
                self.send_turn_start().await;
            }
            Pending::TurnStart => {
                if self.mapper.turn_id.is_none() {
                    self.mapper.turn_id = result.pointer("/turn/id").and_then(Value::as_str).map(str::to_string);
                }
                let steers = self.turn.as_mut().map(|t| std::mem::take(&mut t.steers)).unwrap_or_default();
                if let (Some(thread), Some(turn)) = (self.thread_id.clone(), self.mapper.turn_id.clone()) {
                    for input in steers {
                        self.request("turn/steer", json!({"threadId": thread, "input": input, "expectedTurnId": turn}), Pending::Other).await;
                    }
                    if self.turn.as_ref().is_some_and(|t| t.interrupt_at.is_some()) {
                        self.request("turn/interrupt", json!({"threadId": thread, "turnId": turn}), Pending::Other).await;
                    }
                }
            }
            Pending::Other => {}
        }
    }

    /// `thread/resume` of the known thread (Codex thread id = the session's provider session id),
    /// else `thread/start`, with the agent's instructions, model, policy and MCP servers.
    async fn start_thread(&mut self) {
        let (spec, cwd, mode, model) = {
            let st = self.s.lock();
            let a = st.info.agent.clone();
            (
                st.private.agent_spec.clone().unwrap_or_default(),
                st.info.cwd.clone(),
                a.as_ref().map(|a| a.permission_mode).unwrap_or_default(),
                a.and_then(|a| a.model),
            )
        };
        let (approval, sandbox, _) = permission_policy(mode, &cwd);
        let mut params = json!({
            "cwd": cwd,
            "approvalPolicy": approval,
            "approvalsReviewer": "user",
            "sandbox": sandbox,
            "config": mcp_config(spec.mcp_servers.as_ref(), mode),
        });
        if let Some(sp) = spec.system_prompt.as_ref().filter(|s| !s.is_empty()) {
            params["developerInstructions"] = json!(sp);
        }
        if let Some(m) = codex_model(model.as_deref()) {
            params["model"] = json!(m);
        }
        match self.thread_id.clone() {
            Some(t) => {
                params["threadId"] = json!(t);
                params["excludeTurns"] = json!(true);
                self.resuming = true;
                self.request("thread/resume", params, Pending::Thread).await;
            }
            None => {
                self.resuming = false;
                self.request("thread/start", params, Pending::Thread).await;
            }
        }
    }

    async fn on_error_response(&mut self, kind: Pending, err: &Value) {
        let message = err.get("message").and_then(Value::as_str).unwrap_or("error").to_string();
        if kind == Pending::Thread && self.resuming {
            // the thread is gone (another device, cleaned up): continue in a new one
            tracing::info!(session = %self.s.id, %message, "codex thread/resume failed, starting a new thread");
            self.thread_id = None;
            self.start_thread().await;
            return;
        }
        match kind {
            Pending::Initialize | Pending::Thread => self.fail_startup(format!("Codex did not start a thread: {message}")),
            Pending::TurnStart => self.finish_turn("failed", None, Some(format!("Codex did not start the turn: {message}"))),
            Pending::Other => tracing::debug!(session = %self.s.id, %message, "codex request failed"),
        }
    }

    fn fail_startup(&mut self, message: String) {
        if self.turn.is_some() {
            self.finish_turn("failed", None, Some(message));
        }
        // a fresh process (and thread) next time
        self.ready = false;
        self.stop_process("TERM");
    }

    fn on_notification(&mut self, method: &str, params: &Value) {
        if self.turn.is_none() && method != "account/rateLimits/updated" {
            return;
        }
        let mapped = self.mapper.map(method, params);
        let n = self.turn.as_ref().map(|t| t.number).unwrap_or(0);
        if !mapped.events.is_empty() {
            let mut st = self.s.lock();
            for ev in &mapped.events {
                self.d.emit(&self.s, &mut st, "agent.event", json!({"turn": n, "event": ev}));
            }
        }
        if let Some(end) = mapped.end {
            let interrupted = self.turn.as_ref().is_some_and(|t| t.interrupt_at.is_some());
            let (status, error) = if interrupted && end.status != "succeeded" { ("cancelled", Some("Cancelled".to_string())) } else { (end.status, end.error) };
            let result = if status == "succeeded" { self.mapper.result.clone() } else { None };
            self.finish_turn(status, result, error);
        }
    }

    /// Codex asks: an approval (→ the daemon's approval flow) or something Hive5 never grants.
    fn on_server_request(&mut self, method: &str, id: Value, p: Value) {
        let item = p.get("itemId").and_then(Value::as_str).and_then(|i| self.mapper.items.get(i)).cloned().unwrap_or(Value::Null);
        let decline_cmd = json!({"decision": "decline"});
        let ask: Option<(String, Value, Value, Value, Option<String>)> = match method {
            "item/commandExecution/requestApproval" => {
                let command = p.get("command").and_then(Value::as_str).or_else(|| item.get("command").and_then(Value::as_str)).unwrap_or("");
                let cwd = p.get("cwd").and_then(Value::as_str).or_else(|| item.get("cwd").and_then(Value::as_str)).unwrap_or("");
                let mut input = json!({"command": command, "cwd": cwd});
                if let Some(r) = p.get("reason").and_then(Value::as_str).filter(|r| !r.is_empty()) {
                    input["reason"] = json!(r);
                }
                Some(("Bash".into(), input, json!({"decision": "accept"}), decline_cmd.clone(), p.get("itemId").and_then(Value::as_str).map(str::to_string)))
            }
            "item/fileChange/requestApproval" => {
                let mut with_type = item.clone();
                if with_type.is_object() {
                    with_type["type"] = json!("fileChange");
                } else {
                    with_type = json!({"type": "fileChange", "changes": []});
                }
                let (tool, mut input) = tool_call(&with_type).unwrap_or(("Edit".into(), json!({})));
                if file_changes(&item).is_empty() {
                    input["file_path"] = json!("");
                }
                if let Some(r) = p.get("reason").and_then(Value::as_str).filter(|r| !r.is_empty()) {
                    input["reason"] = json!(r);
                }
                Some((tool, input, json!({"decision": "accept"}), decline_cmd.clone(), p.get("itemId").and_then(Value::as_str).map(str::to_string)))
            }
            "mcpServer/elicitation/request" => {
                let meta = p.get("_meta").or_else(|| p.get("meta")).cloned().unwrap_or(Value::Null);
                let decline = json!({"action": "decline", "content": null, "_meta": null});
                match (meta.get("codex_approval_kind").and_then(Value::as_str), meta.get("tool_name").and_then(Value::as_str)) {
                    (Some("mcp_tool_call"), Some(name)) => {
                        let server = p.get("serverName").and_then(Value::as_str).unwrap_or("mcp");
                        Some((
                            format!("mcp__{server}__{name}"),
                            meta.get("tool_params").cloned().unwrap_or_else(|| json!({})),
                            json!({"action": "accept", "content": {}, "_meta": null}),
                            decline,
                            None,
                        ))
                    }
                    _ => {
                        self.answer(id, decline);
                        return;
                    }
                }
            }
            // extra sandbox permissions are never granted from a session (the agent's mode decides)
            "item/permissions/requestApproval" => {
                self.answer(id, json!({"permissions": {}, "scope": "turn"}));
                return;
            }
            "execCommandApproval" | "applyPatchApproval" => {
                self.answer(id, json!({"decision": "denied"}));
                return;
            }
            _ => None,
        };
        let Some((tool, input, accept, decline, tool_use_id)) = ask else {
            // unknown request: an error, so Codex does not wait forever
            let _ = self
                .tx
                .send(Msg::Write(self.gen, json!({"id": id, "error": {"code": -32601, "message": format!("Hive5 does not support the request {method}")}})));
            return;
        };
        let d = self.d.clone();
        let sid = self.s.id.clone();
        let tx = self.tx.clone();
        let gen = self.gen;
        tokio::spawn(async move {
            let answer = d.permission_request(&sid, tool, input, tool_use_id).await;
            let result = match answer {
                ApprovalAnswer::Allow { .. } => accept,
                ApprovalAnswer::Deny { .. } => decline,
            };
            let _ = tx.send(Msg::Write(gen, json!({"id": id, "result": result})));
        });
    }

    fn answer(&self, id: Value, result: Value) {
        let _ = self.tx.send(Msg::Write(self.gen, json!({"id": id, "result": result})));
    }

    fn on_exit(&mut self, code: Option<i32>, signal: Option<String>) {
        self.proc = None;
        self.ready = false;
        self.pending.clear();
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
        {
            let mut st = self.s.lock();
            self.d.set_lifecycle(&self.s, &mut st, Lifecycle::Suspended);
            self.s.persist_locked(&st);
        }
        let interrupted = self.turn.as_ref().is_some_and(|t| t.interrupt_at.is_some());
        let code_s = code.map(|c| c.to_string()).or(signal.clone()).unwrap_or_else(|| "?".into());
        if self.turn.is_some() {
            if interrupted {
                self.finish_turn("cancelled", None, Some("Cancelled".into()));
            } else {
                let tail = {
                    let ring = self.stderr.lock().unwrap_or_else(|e| e.into_inner());
                    let bytes: Vec<u8> = ring.iter().copied().collect();
                    tail_utf8(&bytes, 2000)
                };
                let last: Vec<&str> = tail.lines().rev().take(5).collect::<Vec<_>>().into_iter().rev().collect();
                let mut msg = format!("The Codex process exited unexpectedly (code {code_s})");
                if !last.is_empty() {
                    msg.push_str(": ");
                    msg.push_str(&last.join("\n"));
                }
                self.finish_turn("failed", None, Some(msg));
            }
        } else if code.is_some_and(|c| c != 0) || signal.is_some() {
            let mut st = self.s.lock();
            self.d.set_status(&self.s, &mut st, SessionStatus::Error, Some(format!("The Codex process exited unexpectedly (code {code_s})")));
            self.s.persist_locked(&st);
        }
    }

    fn finish_turn(&mut self, status: &str, result: Option<String>, error: Option<String>) {
        let Some(t) = self.turn.take() else { return };
        let usage = self.mapper.usage.clone();
        let next = {
            let mut st = self.s.lock();
            self.d.cancel_approvals(&self.s, &mut st, "Turn interrupted");
            if let Some(a) = st.info.agent.as_mut() {
                a.turn_in_progress = false;
                a.last_result = result.clone();
                a.last_error = error.clone();
                if usage.is_some() {
                    a.usage = usage.clone();
                }
            }
            st.private.current_input = None;
            let thread = self.thread_id.clone();
            self.d.emit(
                &self.s,
                &mut st,
                "agent.turn.finished",
                json!({"turn": t.number, "status": status, "result": result, "error": error, "usage": usage, "claudeSessionId": thread}),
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
        self.mapper.reset_turn();
        match next {
            Some(q) => self.pending_start = Some(q),
            None => self.arm_idle(),
        }
    }

    // ---- spawning ----------------------------------------------------------------------------

    fn spawn(&mut self, emit_lifecycle: bool) -> RpcResult<()> {
        let (spec, env, plan, cwd) = {
            let st = self.s.lock();
            let spec = st.private.agent_spec.clone().ok_or_else(|| RpcError::internal("missing agent spec"))?;
            (spec, st.private.env.clone(), st.private.plan.clone(), PathBuf::from(&st.info.cwd))
        };
        isolation::require_dropped_uid(&self.d.caps, &plan, SessionKind::Agent)?;
        let program = self.d.cfg.codex_program();
        let not_found =
            || RpcError::spawn_failed(ErrorReason::CodexNotFound, "Codex CLI (codex) not found: install it (npm i -g @openai/codex) and sign in (codex login)");
        let resolved = isolation::resolve_program(&program, self.d.daemon_env.get("PATH").map(String::as_str)).ok_or_else(not_found)?;
        let dir = self.d.exchange_dir(&self.s);
        let mut argv = vec![resolved.to_string_lossy().into_owned()];
        argv.extend(app_server_args(spec.codex_home.is_some()));
        let mut binds = vec![dir.clone()];
        if let Some(h) = &spec.codex_home {
            binds.push(PathBuf::from(h));
        } else if let Some(home) = env.get("HOME") {
            // Codex keeps its login and threads in ~/.codex
            binds.push(PathBuf::from(home).join(".codex"));
        }
        let ro: Vec<PathBuf> = self.d.self_exe.parent().map(PathBuf::from).into_iter().collect();
        let helpers = self.d.sandbox_helpers(&self.s.id, PROFILE);
        // never Seatbelt: a Codex plan keeps Codex's own Seatbelt sandbox (exempt_codex_from_seatbelt)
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
                not_found()
            } else {
                RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot start codex: {e}"))
            }
        })?;
        self.gen += 1;
        let gen = self.gen;
        self.pending.clear();
        self.ready = false;
        let pid = child.id().unwrap_or(0);
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let tx = self.tx.clone();
        let log_path = dir.join("codex.ndjson");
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
                                if store::rotate_if_larger(&log_path, LOG_MAX).unwrap_or(false) {
                                    log = store::open_append(&log_path, 0o600).ok();
                                }
                            }
                        }
                        if tx.send(Msg::Line(gen, text)).is_err() {
                            return;
                        }
                    }
                    Ok(None) => return,
                    Err(FrameError::TooLong(_)) => tracing::warn!("codex stdout line too long, skipped"),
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
        let tx = self.tx.clone();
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
            let _ = tx.send(Msg::Exit(gen, code, signal));
        });
        self.proc = Some(Proc { pid, stdin });
        {
            let mut st = self.s.lock();
            st.info.pid = Some(pid);
            if emit_lifecycle {
                self.d.set_lifecycle(&self.s, &mut st, Lifecycle::Running);
            }
            self.s.persist_locked(&st);
        }
        // the handshake starts right away; the thread follows its response
        let id = self.next_id;
        self.next_id += 1;
        self.pending.insert(id, Pending::Initialize);
        let init = json!({"id": id, "method": "initialize", "params": {"clientInfo": {"name": "hive5-core", "title": "Hive5 Core", "version": VERSION}, "capabilities": {"experimentalApi": false, "requestAttestation": false}}});
        let _ = self.tx.send(Msg::Write(gen, init));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_never_widens_the_mode() {
        assert_eq!(permission_policy(PermissionMode::ReadOnly, "/w").1, "read-only");
        let (approval, _, sp) = permission_policy(PermissionMode::AskFirst, "/w");
        assert_eq!(approval, "untrusted");
        assert_eq!(sp["networkAccess"], false);
        assert_eq!(sp["writableRoots"][0], "/w");
        assert_eq!(codex_model(Some("sonnet")), None);
        assert_eq!(codex_model(Some("default")), None);
        assert_eq!(codex_model(Some("gpt-6.2-sol")).as_deref(), Some("gpt-6.2-sol"));
        assert!(app_server_args(true).contains(&"cli_auth_credentials_store=\"file\"".to_string()));
        assert!(!app_server_args(false).iter().any(|a| a.contains("cli_auth")));
        let mut servers = std::collections::BTreeMap::new();
        servers.insert("hive".to_string(), json!({"type": "http", "url": "http://x/mcp/run", "headers": {"Authorization": "Bearer t"}}));
        let cfg = mcp_config(Some(&servers), PermissionMode::AskFirst);
        assert_eq!(cfg["mcp_servers.hive"]["default_tools_approval_mode"], "prompt");
        assert_eq!(cfg["mcp_servers.hive"]["http_headers"]["Authorization"], "Bearer t");
    }

    #[test]
    fn full_still_asks_the_server_for_stop_rules() {
        let (approval, sandbox, sp) = permission_policy(PermissionMode::Full, "/w");
        assert_eq!((approval, sandbox), ("untrusted", "workspace-write"));
        assert_eq!(sp["networkAccess"], true);
        let mut servers = std::collections::BTreeMap::new();
        servers.insert("hive".to_string(), json!({"type": "http", "url": "http://x/mcp/run"}));
        servers.insert("postgres".to_string(), json!({"type": "stdio", "command": "pg-mcp"}));
        let cfg = mcp_config(Some(&servers), PermissionMode::Full);
        assert_eq!(cfg["mcp_servers.hive"]["default_tools_approval_mode"], "approve");
        assert_eq!(cfg["mcp_servers.postgres"]["default_tools_approval_mode"], "prompt");
    }
}
