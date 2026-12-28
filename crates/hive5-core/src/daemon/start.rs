use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};

use super::Daemon;
use crate::agent::{self, policy};
use crate::environment::ingress::IngressFeed;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation::{self, Plan};
use crate::session::{PrivateState, Session, SessionState};
use crate::session_skills::{self, SessionSkill};
use crate::store;
use crate::terminal;
use crate::types::{
    AgentEvent, AgentSessionSpec, CoreAgentInfo, CoreIsolationApplied, CoreSession, CoreTerminalInfo, IsolationOptions, Lifecycle, SessionKind,
    SessionStartParams, SessionStatus, TerminalSessionSpec,
};
use crate::util::now_iso;

#[derive(Default)]
pub struct StartExtras {
    pub notices: Vec<String>,
    pub skills: Option<Vec<SessionSkill>>,
    pub app_port: Option<u16>,
    pub ingress: Option<IngressFeed>,
}

impl Daemon {
    pub async fn start_session(self: &Arc<Self>, p: SessionStartParams) -> RpcResult<(CoreSession, bool)> {
        self.start_session_with(p, StartExtras::default()).await
    }

    pub async fn start_session_with(self: &Arc<Self>, mut p: SessionStartParams, extras: StartExtras) -> RpcResult<(CoreSession, bool)> {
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
        isolation::refuse_state_path(&cwd, &self.paths.state, "working directory")?;
        isolation::refuse_protected_path(&cwd, self.host_home().as_deref(), "working directory")?;
        if let Some(env) = &p.env {
            isolation::validate_request_env(env)?;
        }
        let id = format!("s_{}", uuid::Uuid::new_v4());
        let dir = self.paths.session_dir(&id);
        let mut plan = self.start_plan(&p, kind, &roots)?;
        plan.app_port = extras.app_port;
        plan.ingress_port = extras.ingress.as_ref().map(|i| i.app_port);
        isolation::refuse_unprotected_codex(&plan, &cwd, self.host_home().as_deref())?;

        let mut fixed: Vec<(&str, String)> = vec![("HIVE5_CORE_SESSION_ID", id.clone())];
        let ts = now_iso();
        let mut private = PrivateState { idempotency_key: p.idempotency_key.clone(), plan: plan.clone(), isolation: p.isolation.clone(), ..Default::default() };
        let (agent_info, terminal_info) = match kind {
            SessionKind::Agent => {
                let (spec, info) = self.agent_start_spec(&p, &plan, &roots, &mut fixed)?;
                private.agent_spec = Some(spec);
                (Some(info), None)
            }
            SessionKind::Terminal => {
                let (spec, info) = self.terminal_start_spec(&p, &mut fixed);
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
            self.prepare_uid_dirs(&id, uid, &cwd, &private)?;
        }
        let mut notices = extras.notices;
        notices.extend(self.give_skills(&id, &plan, extras.skills.as_deref(), &mut p, &mut private));
        let session = Session::new(id.clone(), dir.clone(), info, private);

        if let Err(e) = self.start_egress(&session).and_then(|()| self.start_ingress(&session, extras.ingress)) {
            self.stop_egress(&id);
            let _ = std::fs::remove_dir_all(&dir);
            let _ = std::fs::remove_dir_all(self.paths.session_run_dir(&id));
            return Err(e);
        }
        let result = match kind {
            SessionKind::Agent => self.launch_agent(&session, &p, &plan, &notices).await,
            SessionKind::Terminal => self.launch_terminal(&session),
        };
        if result.is_err() && !self.sessions.lock().unwrap_or_else(std::sync::PoisonError::into_inner).contains_key(&id) {
            self.stop_egress(&id);
            let _ = std::fs::remove_dir_all(&dir);
            let _ = std::fs::remove_dir_all(self.paths.session_run_dir(&id));
        }
        result
    }

    fn give_skills(&self, id: &str, plan: &Plan, skills: Option<&[SessionSkill]>, p: &mut SessionStartParams, private: &mut PrivateState) -> Vec<String> {
        let (Some(skills), Some(request), Some(spec)) = (skills, p.agent.as_mut(), private.agent_spec.as_mut()) else { return Vec::new() };
        let resumed_with_its_first_instructions = spec.resume.as_deref().is_some_and(|r| !r.is_empty());
        let placed = session_skills::place(&self.paths.state, id, plan.uid, skills, resumed_with_its_first_instructions);
        if let Some(section) = placed.section {
            let target = if resumed_with_its_first_instructions { &mut request.prompt } else { &mut spec.system_prompt };
            *target = Some(match target.take().filter(|t| !t.is_empty()) {
                Some(text) => format!("{text}\n\n{section}"),
                None => section,
            });
        }
        placed.notices
    }

    fn canonical_config_dir(&self, dir: &str) -> RpcResult<Option<String>> {
        let Ok(canon) = std::fs::canonicalize(dir) else { return Ok(None) };
        isolation::refuse_state_path(&canon, &self.paths.state, "config folder")?;
        if isolation::inside_state_at_all(&canon, &self.paths.state) || isolation::inside_state_at_all(Path::new(dir), &self.paths.state) {
            return Err(RpcError::invalid_params_reason(
                ErrorReason::ConfigDirForbidden,
                format!("The config folder {dir} lies inside the Hive5 Core state directory and cannot be given to a session"),
            ));
        }
        Ok(Some(canon.to_string_lossy().into_owned()))
    }

    pub fn terminal_plan(&self, isolation: &IsolationOptions) -> RpcResult<Plan> {
        let plan = isolation::plan(&self.caps, &self.cfg, Some(isolation), &self.workspace_roots(), false, |k| self.uids.uid_for(k))?;
        isolation::require_dropped_uid(&self.caps, &plan, SessionKind::Terminal)?;
        Ok(plan)
    }

    fn start_plan(&self, p: &SessionStartParams, kind: SessionKind, roots: &[PathBuf]) -> RpcResult<Plan> {
        let mut plan = isolation::plan(&self.caps, &self.cfg, p.isolation.as_ref(), roots, kind == SessionKind::Agent, |k| self.uids.uid_for(k))?;
        if p.agent.as_ref().and_then(|a| a.provider.as_deref()) == Some(agent::PROVIDER_CODEX) {
            plan.exempt_codex_from_seatbelt(&self.cfg, p.isolation.as_ref())?;
        }
        isolation::require_dropped_uid(&self.caps, &plan, kind)?;
        for extra in plan.readable.iter().chain(plan.writable.iter()) {
            isolation::refuse_state_path(extra, &self.paths.state, "extra path")?;
        }
        for writable in &plan.writable {
            isolation::refuse_protected_path(writable, self.host_home().as_deref(), "writable path")?;
        }
        isolation::check_mcp_origins(&plan, p.agent.as_ref().and_then(|a| a.mcp_servers.as_ref()))?;
        Ok(plan)
    }

    fn agent_start_spec(
        &self,
        p: &SessionStartParams,
        plan: &Plan,
        roots: &[PathBuf],
        fixed: &mut Vec<(&str, String)>,
    ) -> RpcResult<(AgentSessionSpec, CoreAgentInfo)> {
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
                let canon = isolation::confine_config_dir(&self.cfg, roots, &self.paths.state, &home)?;
                spec.codex_home = Some(canon.to_string_lossy().into_owned());
            } else if let Some(canon) = self.canonical_config_dir(&home)? {
                spec.codex_home = Some(canon);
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
                confined.push(isolation::confine(roots, d)?.to_string_lossy().into_owned());
            }
            spec.plugin_dirs = Some(confined);
        }
        if let Some(dir) = spec.claude_config_dir.clone() {
            if !Path::new(&dir).is_absolute() {
                return Err(RpcError::invalid_params("claudeConfigDir must be an absolute path"));
            }
            if plan.uid.is_some() {
                let canon = isolation::confine_config_dir(&self.cfg, roots, &self.paths.state, &dir)?;
                spec.claude_config_dir = Some(canon.to_string_lossy().into_owned());
            } else if let Some(canon) = self.canonical_config_dir(&dir)? {
                spec.claude_config_dir = Some(canon);
            }
            fixed.push(("CLAUDE_CONFIG_DIR", spec.claude_config_dir.clone().unwrap_or(dir)));
        }
        fixed.push(("CLAUDE_CODE_ENTRYPOINT", "hive5-core".into()));
        fixed.push(("DISABLE_AUTOUPDATER", "1".into()));
        fixed.push((policy::NO_FILE_MENTIONS.0, policy::NO_FILE_MENTIONS.1.into()));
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
        Ok((spec, info))
    }

    fn terminal_start_spec(&self, p: &SessionStartParams, fixed: &mut Vec<(&str, String)>) -> (TerminalSessionSpec, CoreTerminalInfo) {
        let spec = p.terminal.clone().unwrap_or_default();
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
        (spec, info)
    }

    #[cfg(unix)]
    fn prepare_uid_dirs(&self, id: &str, uid: u32, cwd: &Path, private: &PrivateState) -> RpcResult<()> {
        self.prepare_exchange_dir(id, uid)
            .map_err(|e| RpcError::spawn_failed(ErrorReason::IsolationUnavailable, format!("Cannot prepare the session exchange directory: {e}")))?;
        let home = self.paths.homes().join(uid.to_string());
        let mut dirs: Vec<&Path> = vec![&home, cwd];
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
        Ok(())
    }

    async fn launch_agent(self: &Arc<Self>, session: &Arc<Session>, p: &SessionStartParams, plan: &Plan, notices: &[String]) -> RpcResult<(CoreSession, bool)> {
        let prompt = p.agent.as_ref().and_then(|a| a.prompt.clone()).filter(|t| !t.is_empty());
        let attachments = p.agent.as_ref().and_then(|a| a.attachments.clone()).unwrap_or_default();
        match agent::create(self.clone(), session.clone(), true) {
            Ok(handle) => {
                self.agents.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(session.id.clone(), handle.clone());
                self.register(session);
                let snap = {
                    let mut st = session.lock();
                    st.info.lifecycle = Lifecycle::Running;
                    let snap = st.info.clone();
                    self.emit(session, &mut st, "session.created", json!({"session": snap}));
                    self.emit_start_notices(session, &mut st, p, plan, notices);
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

    fn emit_start_notices(&self, session: &Session, st: &mut SessionState, p: &SessionStartParams, plan: &Plan, notices: &[String]) {
        for text in notices {
            self.emit(session, st, "agent.event", json!({"turn": 0, "event": AgentEvent::Thinking { text: text.clone() }}));
        }
        if plan.sandbox_unavailable && notices.is_empty() {
            let wanted = p.isolation.as_ref().and_then(|i| i.sandbox).or(self.cfg.isolation.sandbox).unwrap_or_default();
            let name = if wanted == crate::types::SandboxMode::Seatbelt { "Seatbelt" } else { "bwrap" };
            self.emit(
                session,
                st,
                "agent.event",
                json!({"turn": 0, "event": AgentEvent::Thinking { text: format!("Sandbox unavailable: the session runs without {name}.") }}),
            );
        }
        if plan.codex_own_sandbox {
            self.emit(
                session,
                st,
                "agent.event",
                json!({"turn": 0, "event": AgentEvent::Thinking { text: "Sandbox: Codex runs its commands in its own Seatbelt sandbox (macOS cannot nest a second one), so the Hive5 Seatbelt profile is not applied: writes stay in the workspace, reads outside it are not confined.".into() }}),
            );
        }
        if plan.cgroup_unavailable {
            let why = self.caps.cgroup.reason.clone().unwrap_or_else(|| "not available for this session".into());
            self.emit(
                session,
                st,
                "agent.event",
                json!({"turn": 0, "event": AgentEvent::Thinking { text: format!("Cgroup limits unavailable ({why}): the session runs with rlimits only.") }}),
            );
        }
    }

    fn launch_terminal(self: &Arc<Self>, session: &Arc<Session>) -> RpcResult<(CoreSession, bool)> {
        match terminal::spawn(self.clone(), session) {
            Ok(t) => {
                self.terminals.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(session.id.clone(), t);
                self.register(session);
                let mut st = session.lock();
                st.info.lifecycle = Lifecycle::Running;
                let snap = st.info.clone();
                self.emit(session, &mut st, "session.created", json!({"session": snap}));
                session.persist_locked(&st);
                Ok((st.info.clone(), true))
            }
            Err(e) => Err(e),
        }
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
}
