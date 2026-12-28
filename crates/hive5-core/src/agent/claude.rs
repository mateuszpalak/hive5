use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::driver::{Actor, Driver, Launch, Turn};
use super::input;
use super::mapper::{CliResult, Mapper};
use super::policy;
use super::read_scope;
use super::AgentHandle;
use super::TurnStatus;
use crate::agent_config::{Cli, ConfigFolder};
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation::{self, Plan};
use crate::permission;
use crate::session::{Session, SessionState};
use crate::store;
use crate::types::{AgentEvent, AgentSessionSpec, SystemPromptMode, TokenUsage};
use crate::util::uuid;

const LONG_PROMPT: usize = 64 * 1024;
const PROFILE: crate::seccomp::Profile = crate::seccomp::Profile::Strict;
const RESUME_MISSING: &str = "No conversation found with session ID";

fn resume_missing(stderr_tail: &str) -> bool {
    stderr_tail.contains(RESUME_MISSING)
}

pub(super) struct Claude {
    mapper: Mapper,
    permission_socket: PathBuf,
    permission_task: Option<tokio::task::JoinHandle<()>>,
    resumed: bool,
    lost_before_turn: bool,
}

pub(super) struct ClaudeTurn {
    initial_uuid: String,
    unacked: HashSet<String>,
    usage: Option<TokenUsage>,
    last: Option<CliResult>,
    content: Vec<serde_json::Value>,
    fresh_retry: bool,
}

pub(super) fn create(d: Arc<Daemon>, s: Arc<Session>, spawn_now: bool) -> RpcResult<AgentHandle> {
    let uid = s.lock().private.plan.uid;
    let (sock_path, task) = permission::serve_session(d.clone(), &s, uid)
        .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot create the approval socket: {e}")))?;
    let claude_session = s.lock().info.agent.as_ref().and_then(|a| a.claude_session_id.clone());
    let drv =
        Claude { mapper: Mapper::new(claude_session), permission_socket: sock_path, permission_task: Some(task), resumed: false, lost_before_turn: false };
    let (mut actor, handle) = Actor::new(d, s, drv);
    if spawn_now {
        if let Err(e) = actor.spawn(false) {
            if let Some(t) = actor.drv.permission_task.take() {
                t.abort();
            }
            return Err(e);
        }
        actor.arm_idle();
    }
    tokio::spawn(actor.run());
    Ok(handle)
}

impl Driver for Claude {
    type TurnState = ClaudeTurn;
    const NAME: &'static str = "claude";
    const TITLE: &'static str = "Claude";
    const INTERRUPT_SIGINT_AFTER: Option<Duration> = Some(Duration::from_secs(5));
    const INTERRUPT_KILL_AFTER: Duration = Duration::from_secs(15);
    const SAVES_IMAGES: bool = false;

    fn launch(a: &mut Actor<Self>) -> RpcResult<Launch> {
        a.launch_claude()
    }

    fn not_found() -> RpcError {
        RpcError::spawn_failed(ErrorReason::ClaudeNotFound, "Claude Code CLI (claude) not found: install it")
    }

    fn begin_turn(a: &mut Actor<Self>, content: Vec<Value>, _number: u32) -> RpcResult<ClaudeTurn> {
        a.drv.mapper.reset_turn();
        let id = uuid();
        Ok(ClaudeTurn { initial_uuid: id.clone(), unacked: HashSet::from([id]), usage: None, last: None, content, fresh_retry: false })
    }

    async fn send_turn(a: &mut Actor<Self>, _spawned: bool) {
        if std::mem::replace(&mut a.drv.lost_before_turn, false) {
            a.forget_missing_conversation();
        }
        let Some(t) = a.turn.as_ref() else { return };
        let line = input::user_message_line(&t.state.content, &t.state.initial_uuid, a.drv.mapper.claude_session_id.as_deref());
        a.write_line(&line);
    }

    async fn steer(a: &mut Actor<Self>, content: Vec<Value>) -> RpcResult<()> {
        let id = uuid();
        let line = input::user_message_line(&content, &id, a.drv.mapper.claude_session_id.as_deref());
        if let Some(t) = a.turn.as_mut() {
            t.state.unacked.insert(id);
        }
        a.write_line(&line);
        Ok(())
    }

    fn mark_interrupt(a: &mut Actor<Self>) {
        a.drv.mapper.interrupting = true;
    }

    async fn interrupt_process(a: &mut Actor<Self>) {
        let line = input::interrupt_line(&uuid());
        a.write_line(&line);
    }

    async fn on_line(a: &mut Actor<Self>, line: &str) {
        a.claude_line(line);
    }

    async fn recover_exit(a: &mut Actor<Self>) -> bool {
        a.start_fresh_after_missing_resume()
    }

    fn turn_usage(a: &mut Actor<Self>, t: &Turn<ClaudeTurn>) -> Option<TokenUsage> {
        a.d.refresh_config_dir(&a.s);
        t.state.usage.clone()
    }

    fn session_id(a: &Actor<Self>, st: &SessionState) -> Option<String> {
        a.drv.mapper.claude_session_id.clone().or_else(|| st.info.agent.as_ref().and_then(|x| x.claude_session_id.clone()))
    }

    fn on_stopped(a: &mut Actor<Self>) {
        if let Some(t) = a.drv.permission_task.take() {
            t.abort();
        }
        let _ = std::fs::remove_file(&a.drv.permission_socket);
    }
}

impl Actor<Claude> {
    fn claude_line(&mut self, line: &str) {
        let mapped = self.drv.mapper.map_line(line);
        let mut st = self.s.lock();
        if let Some(sid) = mapped.claude_session {
            if let Some(a) = st.info.agent.as_mut() {
                a.claude_session_id = Some(sid.clone());
            }
            self.d.emit(&self.s, &mut st, "agent.claude_session", json!({"claudeSessionId": sid}));
            self.s.persist_locked(&st);
        }
        if let (Some(ack), Some(t)) = (mapped.replay_ack, self.turn.as_mut()) {
            t.state.unacked.remove(&ack);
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
        t.state.usage = Some(match &t.state.usage {
            Some(u) => u.add(&res.usage),
            None => res.usage.clone(),
        });
        let initial = t.state.initial_uuid.clone();
        t.state.unacked.remove(&initial);
        let interrupted = t.interrupt_at.is_some();
        let pending_steers = !t.state.unacked.is_empty();
        t.state.last = Some(res.clone());
        self.drv.resumed = false;
        self.drv.mapper.reset_turn();
        if interrupted {
            self.finish_turn(TurnStatus::Cancelled, None, Some("Cancelled".into()));
        } else if pending_steers {
        } else if res.ok {
            self.finish_turn(TurnStatus::Succeeded, res.result.as_deref(), None);
        } else {
            self.finish_turn(TurnStatus::Failed, None, res.error);
        }
    }

    fn start_fresh_after_missing_resume(&mut self) -> bool {
        let resumed = std::mem::replace(&mut self.drv.resumed, false);
        let Some(t) = self.turn.as_ref() else {
            if resumed && resume_missing(&self.stderr_tail()) {
                self.drv.lost_before_turn = true;
                self.clear_stderr();
            }
            return false;
        };
        if !resumed || t.state.fresh_retry || t.interrupt_at.is_some() || t.state.last.is_some() {
            return false;
        }
        if !resume_missing(&self.stderr_tail()) {
            return false;
        }
        let Some(t) = self.turn.as_mut() else { return false };
        t.state.fresh_retry = true;
        let (uuid, content) = (t.state.initial_uuid.clone(), t.state.content.clone());
        self.clear_stderr();
        self.forget_missing_conversation();
        if let Err(e) = self.spawn(true) {
            self.finish_turn(TurnStatus::Failed, None, Some(e.message));
            return true;
        }
        let line = input::user_message_line(&content, &uuid, None);
        self.write_line(&line);
        true
    }

    fn forget_missing_conversation(&mut self) {
        let Some(number) = self.turn.as_ref().map(|t| t.number) else { return };
        tracing::info!(session = %self.s.id, "claude could not resume the session, starting a new one");
        self.drv.mapper = Mapper::new(None);
        let mut st = self.s.lock();
        if let Some(a) = st.info.agent.as_mut() {
            a.claude_session_id = None;
        }
        let notice = AgentEvent::Thinking { text: "The earlier Claude conversation is not available on this device; continuing in a new session.".into() };
        self.d.emit(&self.s, &mut st, "agent.event", json!({"turn": number, "event": notice}));
        self.s.persist_locked(&st);
        drop(st);
    }

    fn launch_claude(&mut self) -> RpcResult<Launch> {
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
                a.claude_session_id.or_else(|| self.drv.mapper.claude_session_id.clone()),
                a.permission_mode,
            )
        };
        isolation::require_dropped_uid(&self.d.caps, &plan, crate::types::SessionKind::Agent)?;
        let program = self.d.cfg.claude_program();
        let resolved = self.d.host_program(&program).map_err(|e| match e {
            isolation::HostProgram::NotFound => Claude::not_found(),
            isolation::HostProgram::Refused(m) => RpcError::spawn_failed(ErrorReason::SpawnError, m),
        })?;
        let dir = self
            .d
            .ready_exchange_dir(&self.s)
            .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot prepare the session exchange directory: {e}")))?;
        let mcp_path = self.write_mcp_config(&spec, &plan, &dir)?;
        let mut args = base_args(model, &spec, &plan, &dir)?;
        self.drv.resumed = false;
        if let Some(r) = resume.filter(|r| !r.is_empty() && !self.drv.lost_before_turn) {
            args.extend(["--resume".into(), r]);
            self.drv.resumed = true;
        }
        if let Some(n) = spec.max_turns {
            args.extend(["--max-turns".into(), n.to_string()]);
        }
        let sources = spec.setting_sources.clone().unwrap_or_else(|| vec!["user".into()]);
        args.extend(["--setting-sources".into(), sources.join(",")]);
        for d in spec.plugin_dirs.iter().flatten() {
            args.extend(["--plugin-dir".into(), d.clone()]);
        }
        self.guard_args(&spec, &plan, &dir, &mut args)?;
        args.extend(["--mcp-config".into(), mcp_path.to_string_lossy().into_owned(), "--strict-mcp-config".into()]);
        args.extend(["--permission-prompt-tool".into(), policy::PERMISSION_TOOL.into()]);
        let allowed = policy::allowed_tools(spec.allowed_tools.as_deref().unwrap_or(&[]), read_scope::asks_outside(&plan, permission_mode));
        let disallowed = policy::disallowed_tools(permission_mode, spec.disallowed_tools.as_deref().unwrap_or(&[]));
        args.extend(["--allowedTools".into(), allowed.join(",")]);
        args.extend(["--disallowedTools".into(), disallowed.join(",")]);

        let mut argv = vec![resolved.to_string_lossy().into_owned()];
        argv.extend(args);
        let daemon_binds = exchange_binds(&self.drv.permission_socket, &dir);
        let config = config_folder(&spec, &env);
        let mut helpers = self.d.sandbox_helpers(&self.s.id, PROFILE);
        helpers.keychain = true;
        helpers.permission_socket = Some(self.drv.permission_socket.clone());
        Ok(Launch { argv, read_only: vec![dir.clone()], daemon_binds, config, helpers, plan, env, cwd, dir })
    }

    fn write_mcp_config(&self, spec: &AgentSessionSpec, plan: &Plan, dir: &Path) -> RpcResult<PathBuf> {
        let mut servers = serde_json::Map::new();
        for (k, v) in spec.mcp_servers.clone().unwrap_or_default() {
            servers.insert(k, v);
        }
        servers.insert(
            policy::PERMISSION_SERVER.into(),
            json!({"type": "stdio", "command": self.d.self_exe, "args": ["mcp-permission", "--socket", self.drv.permission_socket]}),
        );
        let mcp_path = dir.join("mcp.json");
        let mut mcp_bytes = serde_json::to_vec_pretty(&json!({"mcpServers": servers})).map_err(|e| RpcError::internal(e.to_string()))?;
        mcp_bytes.push(b'\n');
        write_shared(plan, &mcp_path, &mcp_bytes)?;
        Ok(mcp_path)
    }

    fn guard_args(&self, spec: &AgentSessionSpec, plan: &Plan, dir: &Path, args: &mut Vec<String>) -> RpcResult<()> {
        let Some(g) = spec.guards.as_ref().filter(|g| crate::hook::active(g)) else { return Ok(()) };
        let files =
            crate::hook::HookFiles { config: dir.join("guards.json"), state: dir.join("hooks").join("state.json"), settings: dir.join("settings.json") };
        let mut cfg = serde_json::to_vec(g).map_err(|e| RpcError::internal(e.to_string()))?;
        cfg.push(b'\n');
        write_shared(plan, &files.config, &cfg)?;
        prepare_hooks_dir(&dir.join("hooks"), plan.uid)
            .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot prepare the hooks: {e}")))?;
        let mut settings = serde_json::to_vec_pretty(&crate::hook::settings_json(&self.d.self_exe, &files)).map_err(|e| RpcError::internal(e.to_string()))?;
        settings.push(b'\n');
        write_shared(plan, &files.settings, &settings)?;
        args.extend(["--settings".into(), files.settings.to_string_lossy().into_owned()]);
        Ok(())
    }
}

fn exchange_binds(socket: &Path, dir: &Path) -> Vec<PathBuf> {
    vec![dir.join("hooks"), socket.to_path_buf()]
}

fn config_folder(spec: &AgentSessionSpec, env: &std::collections::BTreeMap<String, String>) -> Option<ConfigFolder> {
    match &spec.claude_config_dir {
        Some(c) => Some(ConfigFolder::explicit(Cli::Claude, PathBuf::from(c))),
        None => env.get("HOME").map(|home| ConfigFolder::in_home(Cli::Claude, Path::new(home))),
    }
}

fn base_args(model: Option<String>, spec: &AgentSessionSpec, plan: &Plan, dir: &Path) -> RpcResult<Vec<String>> {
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
            write_shared(plan, &f, sp.as_bytes())?;
            args.extend([if replace { "--system-prompt-file" } else { "--append-system-prompt-file" }.into(), f.to_string_lossy().into_owned()]);
        } else {
            args.extend([if replace { "--system-prompt" } else { "--append-system-prompt" }.into(), sp.clone()]);
        }
    }
    Ok(args)
}

fn write_shared(plan: &Plan, path: &Path, bytes: &[u8]) -> RpcResult<()> {
    let mode = if plan.uid.is_some() { 0o640 } else { 0o600 };
    store::write_atomic(path, bytes, mode).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.to_string()))?;
    #[cfg(unix)]
    if let Some(gid) = plan.gid {
        nix::unistd::chown(path, None, Some(nix::unistd::Gid::from_raw(gid))).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.to_string()))?;
    }
    Ok(())
}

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
    use super::{exchange_binds, resume_missing};
    use std::path::Path;

    #[test]
    fn only_the_own_socket_and_hooks_folder_are_writable() {
        let shared = Path::new("/run/user/1000/hive5-core/p");
        let dir = Path::new("/state/srun/s_1");
        let binds = exchange_binds(&shared.join("abc.sock"), dir);
        assert_eq!(binds, vec![dir.join("hooks"), shared.join("abc.sock")]);
        assert!(!binds.iter().any(|b| b == shared || b == dir), "neither the shared socket folder nor the exchange folder is writable");
    }

    #[test]
    fn detects_a_session_the_cli_cannot_resume() {
        assert!(resume_missing("Error: No conversation found with session ID: 1f0c-aa\n"));
        assert!(!resume_missing("crashed on purpose"));
        assert!(!resume_missing(""));
    }
}
