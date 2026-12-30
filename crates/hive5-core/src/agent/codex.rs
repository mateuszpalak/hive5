use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::codex_events::{file_changes, tool_call, CodexMapper};
use super::codex_reads::{self, ReadLimits};
use super::driver::{Actor, Driver, Launch, ProcMsg, Turn};
use super::{AgentHandle, TurnStatus};
use crate::agent_config::{Cli, ConfigFolder};
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation;
use crate::session::{ApprovalAnswer, Session, SessionState};
use crate::signal::ProcSignal;
use crate::types::{PermissionMode, SessionKind, TokenUsage, VERSION};

const PROFILE: crate::seccomp::Profile = crate::seccomp::Profile::Nested;
const PROJECT_DOC: &str = "AGENTS.md";
const FEATURES_OFF: &[&str] = &["hooks", "plugins", "apps", "multi_agent", "browser_use", "computer_use", "image_generation", "in_app_browser"];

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

pub fn permission_policy(mode: PermissionMode, cwd: &str) -> (&'static str, &'static str, Value) {
    let ws = |network: bool| json!({"type": "workspaceWrite", "writableRoots": [cwd], "networkAccess": network, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false});
    match mode {
        PermissionMode::ReadOnly => ("never", "read-only", json!({"type": "readOnly", "networkAccess": false})),
        PermissionMode::AskFirst => ("untrusted", "workspace-write", ws(false)),
        PermissionMode::Full => ("untrusted", "workspace-write", ws(true)),
    }
}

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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Pending {
    Initialize,
    Thread,
    TurnStart,
    Other,
}

pub(super) struct Codex {
    next_id: u64,
    pending: HashMap<u64, Pending>,
    ready: bool,
    resuming: bool,
    thread_id: Option<String>,
    mapper: CodexMapper,
    read_limits: Option<ReadLimits>,
    without_project_doc: bool,
}

pub(super) struct CodexTurn {
    input: Option<Vec<Value>>,
    steers: Vec<Vec<Value>>,
}

pub fn create(d: Arc<Daemon>, s: Arc<Session>, spawn_now: bool) -> RpcResult<AgentHandle> {
    let thread_id = s.lock().info.agent.as_ref().and_then(|a| a.claude_session_id.clone());
    let drv = Codex {
        next_id: 1,
        pending: HashMap::new(),
        ready: false,
        resuming: false,
        thread_id,
        mapper: CodexMapper::default(),
        read_limits: None,
        without_project_doc: false,
    };
    let (mut actor, handle) = Actor::new(d, s, drv);
    if spawn_now {
        actor.spawn(false)?;
        actor.arm_idle();
    }
    tokio::spawn(actor.run());
    Ok(handle)
}

impl Driver for Codex {
    type TurnState = CodexTurn;
    const NAME: &'static str = "codex";
    const TITLE: &'static str = "Codex";
    const INTERRUPT_SIGINT_AFTER: Option<Duration> = None;
    const INTERRUPT_KILL_AFTER: Duration = Duration::from_secs(10);
    const SAVES_IMAGES: bool = true;

    fn launch(a: &mut Actor<Self>) -> RpcResult<Launch> {
        let (spec, mut env, plan, cwd, mode) = {
            let st = a.s.lock();
            let spec = st.private.agent_spec.clone().ok_or_else(|| RpcError::internal("missing agent spec"))?;
            let mode = st.info.agent.as_ref().map(|a| a.permission_mode).unwrap_or_default();
            (spec, st.private.env.clone(), st.private.plan.clone(), PathBuf::from(&st.info.cwd), mode)
        };
        isolation::require_dropped_uid(&a.d.caps, &plan, SessionKind::Agent)?;
        let program = a.d.cfg.codex_program();
        let resolved = a.d.host_program(&program).map_err(|e| match e {
            isolation::HostProgram::NotFound => Self::not_found(),
            isolation::HostProgram::Refused(m) => RpcError::spawn_failed(ErrorReason::SpawnError, m),
        })?;
        let dir =
            a.d.ready_exchange_dir(&a.s)
                .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot prepare the session exchange directory: {e}")))?;
        let mut argv = vec![resolved.to_string_lossy().into_owned()];
        argv.extend(app_server_args(spec.codex_home.is_some()));
        let config = match &spec.codex_home {
            Some(h) => Some(ConfigFolder::explicit(Cli::Codex, PathBuf::from(h))),
            None => env.get("HOME").map(|home| ConfigFolder::in_home(Cli::Codex, Path::new(home))),
        };
        a.drv.without_project_doc = false;
        a.drv.read_limits = if codex_reads::needed(&plan, mode) {
            let tmp = if mode == PermissionMode::ReadOnly { None } else { Some(a.d.private_tmp(&a.s, &plan, &mut env)?) };
            a.d.prepare_attachment_dir(&a.s, None).map_err(|e| RpcError::internal(format!("Cannot prepare the attachment folder: {e}")))?;
            Some(codex_reads::of_session(&a.d, &a.s, &resolved, tmp.as_deref()))
        } else {
            None
        };
        let helpers = a.d.sandbox_helpers(&a.s.id, PROFILE);
        Ok(Launch { argv, read_only: vec![dir.clone()], daemon_binds: Vec::new(), config, helpers, plan, env, cwd, dir })
    }

    fn not_found() -> RpcError {
        RpcError::spawn_failed(ErrorReason::CodexNotFound, "Codex CLI (codex) not found: install it (npm i -g @openai/codex) and sign in (codex login)")
    }

    fn after_spawn(a: &mut Actor<Self>) {
        a.drv.pending.clear();
        a.drv.ready = false;
        let id = a.drv.next_id;
        a.drv.next_id += 1;
        a.drv.pending.insert(id, Pending::Initialize);
        let init = json!({"id": id, "method": "initialize", "params": {"clientInfo": {"name": "hive5-core", "title": "Hive5 Core", "version": VERSION}, "capabilities": {"experimentalApi": false, "requestAttestation": false}}});
        let _ = a.proc_tx.send(ProcMsg::Write(a.gen, init));
    }

    fn begin_turn(a: &mut Actor<Self>, content: Vec<Value>, _number: u32) -> RpcResult<CodexTurn> {
        let input = codex_input(content);
        a.drv.mapper.reset_turn();
        Ok(CodexTurn { input: Some(input), steers: Vec::new() })
    }

    async fn send_turn(a: &mut Actor<Self>, spawned: bool) {
        if !spawned && a.drv.ready {
            a.send_turn_start();
        }
    }

    async fn steer(a: &mut Actor<Self>, content: Vec<Value>) -> RpcResult<()> {
        let input = codex_input(content);
        match (a.drv.thread_id.clone(), a.drv.mapper.turn_id.clone()) {
            (Some(thread), Some(turn_id)) if a.drv.ready => {
                a.request("turn/steer", json!({"threadId": thread, "input": input, "expectedTurnId": turn_id}), Pending::Other);
            }
            _ => {
                if let Some(t) = a.turn.as_mut() {
                    t.state.steers.push(input);
                }
            }
        }
        Ok(())
    }

    async fn interrupt_process(a: &mut Actor<Self>) {
        if let (Some(thread), Some(turn)) = (a.drv.thread_id.clone(), a.drv.mapper.turn_id.clone()) {
            a.request("turn/interrupt", json!({"threadId": thread, "turnId": turn}), Pending::Other);
        }
    }

    async fn on_line(a: &mut Actor<Self>, line: &str) {
        a.codex_line(line);
    }

    fn on_process_gone(a: &mut Actor<Self>) {
        a.drv.ready = false;
        a.drv.pending.clear();
    }

    fn turn_usage(a: &mut Actor<Self>, _t: &Turn<CodexTurn>) -> Option<TokenUsage> {
        a.drv.mapper.usage.clone()
    }

    fn session_id(a: &Actor<Self>, _st: &SessionState) -> Option<String> {
        a.drv.thread_id.clone()
    }

    fn after_finish(a: &mut Actor<Self>) {
        a.drv.mapper.reset_turn();
    }
}

impl Actor<Codex> {
    fn send_turn_start(&mut self) {
        let Some(input) = self.turn.as_mut().and_then(|t| t.state.input.take()) else { return };
        let (cwd, mode, model) = {
            let st = self.s.lock();
            let a = st.info.agent.clone();
            (st.info.cwd.clone(), a.as_ref().map(|a| a.permission_mode).unwrap_or_default(), a.and_then(|a| a.model))
        };
        let (approval, _, sandbox_policy) = permission_policy(mode, &cwd);
        let mut params = json!({"threadId": self.drv.thread_id, "input": input, "cwd": cwd, "approvalPolicy": approval, "approvalsReviewer": "user"});
        if self.drv.read_limits.is_none() {
            params["sandboxPolicy"] = sandbox_policy;
        }
        if let Some(m) = codex_model(model.as_deref()) {
            params["model"] = json!(m);
        }
        self.request("turn/start", params, Pending::TurnStart);
    }

    fn request(&mut self, method: &str, params: Value, kind: Pending) {
        let id = self.drv.next_id;
        self.drv.next_id += 1;
        self.drv.pending.insert(id, kind);
        let msg: serde_json::Map<String, Value> =
            [("id".to_string(), json!(id)), ("method".to_string(), Value::from(method)), ("params".to_string(), params)].into_iter().collect();
        self.write_json(&Value::Object(msg));
    }

    fn codex_line(&mut self, line: &str) {
        let Ok(msg) = serde_json::from_str::<Value>(line) else { return };
        let method = msg.get("method").and_then(Value::as_str).map(str::to_string);
        let id = msg.get("id").cloned();
        match (method, id) {
            (Some(method), Some(id)) if !id.is_null() => self.on_server_request(&method, id, msg.get("params").unwrap_or(&Value::Null)),
            (Some(method), _) => self.on_notification(&method, msg.get("params").unwrap_or(&Value::Null)),
            (None, Some(id)) => {
                let Some(kind) = id.as_u64().and_then(|i| self.drv.pending.remove(&i)) else { return };
                match msg.get("error") {
                    Some(err) => self.on_error_response(kind, err),
                    None => self.on_response(kind, msg.get("result").unwrap_or(&Value::Null)),
                }
            }
            _ => {}
        }
    }

    fn on_response(&mut self, kind: Pending, result: &Value) {
        match kind {
            Pending::Initialize => {
                self.write_json(&json!({"method": "initialized"}));
                self.start_thread();
            }
            Pending::Thread => {
                let id = result.pointer("/thread/id").and_then(Value::as_str).map(str::to_string);
                let Some(id) = id else {
                    self.fail_startup("Codex returned no thread id".into());
                    return;
                };
                if self.drv.read_limits.as_ref().is_some_and(|limits| !limits.applied_in(result)) {
                    self.fail_startup(codex_reads::UNCONFINED.into());
                    return;
                }
                self.drv.ready = true;
                if self.drv.thread_id.as_deref() != Some(id.as_str()) {
                    self.drv.thread_id = Some(id.clone());
                    let mut st = self.s.lock();
                    if let Some(a) = st.info.agent.as_mut() {
                        a.claude_session_id = Some(id.clone());
                    }
                    self.d.emit(&self.s, &mut st, "agent.claude_session", json!({"claudeSessionId": id}));
                    self.s.persist_locked(&st);
                    drop(st);
                }
                self.send_turn_start();
            }
            Pending::TurnStart => {
                if self.drv.mapper.turn_id.is_none() {
                    self.drv.mapper.turn_id = result.pointer("/turn/id").and_then(Value::as_str).map(str::to_string);
                }
                let steers = self.turn.as_mut().map(|t| std::mem::take(&mut t.state.steers)).unwrap_or_default();
                if let (Some(thread), Some(turn)) = (self.drv.thread_id.clone(), self.drv.mapper.turn_id.clone()) {
                    for input in steers {
                        self.request("turn/steer", json!({"threadId": thread, "input": input, "expectedTurnId": turn}), Pending::Other);
                    }
                    if self.turn.as_ref().is_some_and(|t| t.interrupt_at.is_some()) {
                        self.request("turn/interrupt", json!({"threadId": thread, "turnId": turn}), Pending::Other);
                    }
                }
            }
            Pending::Other => {}
        }
    }

    fn start_thread(&mut self) {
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
            "config": mcp_config(spec.mcp_servers.as_ref(), mode),
        });
        match &self.drv.read_limits {
            Some(limits) => limits.add_to(&mut params["config"]),
            None => params["sandbox"] = json!(sandbox),
        }
        if self.drv.without_project_doc {
            params["config"]["project_doc_max_bytes"] = json!(0);
        }
        if let Some(sp) = spec.system_prompt.as_ref().filter(|s| !s.is_empty()) {
            params["developerInstructions"] = json!(sp);
        }
        if let Some(m) = codex_model(model.as_deref()) {
            params["model"] = json!(m);
        }
        if let Some(t) = self.drv.thread_id.clone() {
            params["threadId"] = json!(t);
            params["excludeTurns"] = json!(true);
            self.drv.resuming = true;
            self.request("thread/resume", params, Pending::Thread);
        } else {
            self.drv.resuming = false;
            self.request("thread/start", params, Pending::Thread);
        }
    }

    fn on_error_response(&mut self, kind: Pending, err: &Value) {
        let message = err.get("message").and_then(Value::as_str).unwrap_or("error").to_string();
        if kind == Pending::Thread && self.drv.read_limits.is_some() && !self.drv.without_project_doc && message.contains(PROJECT_DOC) {
            self.drv.without_project_doc = true;
            self.notice(codex_reads::NO_PROJECT_DOC);
            self.start_thread();
            return;
        }
        if kind == Pending::Thread && self.drv.resuming {
            tracing::info!(session = %self.s.id, %message, "codex thread/resume failed, starting a new thread");
            self.drv.thread_id = None;
            self.start_thread();
            return;
        }
        match kind {
            Pending::Initialize | Pending::Thread => self.fail_startup(format!("Codex did not start a thread: {message}")),
            Pending::TurnStart => self.finish_turn(TurnStatus::Failed, None, Some(format!("Codex did not start the turn: {message}"))),
            Pending::Other => tracing::debug!(session = %self.s.id, %message, "codex request failed"),
        }
    }

    fn notice(&self, text: &str) {
        let turn = self.turn.as_ref().map_or(0, |t| t.number);
        let mut st = self.s.lock();
        self.d.emit(&self.s, &mut st, "agent.event", json!({"turn": turn, "event": {"type": "thinking", "text": text}}));
    }

    fn fail_startup(&mut self, message: String) {
        if self.turn.is_some() {
            self.finish_turn(TurnStatus::Failed, None, Some(message));
        }
        self.drv.ready = false;
        self.stop_process(ProcSignal::Term);
    }

    fn on_notification(&mut self, method: &str, params: &Value) {
        if self.turn.is_none() && method != "account/rateLimits/updated" {
            return;
        }
        let mapped = self.drv.mapper.map(method, params);
        let n = self.turn.as_ref().map_or(0, |t| t.number);
        if !mapped.events.is_empty() {
            let mut st = self.s.lock();
            for ev in &mapped.events {
                self.d.emit(&self.s, &mut st, "agent.event", json!({"turn": n, "event": ev}));
            }
        }
        if let Some(end) = mapped.end {
            let interrupted = self.turn.as_ref().is_some_and(|t| t.interrupt_at.is_some());
            let (status, error) = if interrupted && end.status != TurnStatus::Succeeded {
                (TurnStatus::Cancelled, Some("Cancelled".to_string()))
            } else {
                (end.status, end.error)
            };
            let result = if status == TurnStatus::Succeeded { self.drv.mapper.result.clone() } else { None };
            self.finish_turn(status, result.as_deref(), error);
        }
    }

    fn on_server_request(&self, method: &str, id: Value, p: &Value) {
        let item = p.get("itemId").and_then(Value::as_str).and_then(|i| self.drv.mapper.items.get(i)).cloned().unwrap_or(Value::Null);
        let decline_cmd = json!({"decision": "decline"});
        let ask: Option<(String, Value, Value, Value, Option<String>)> = match method {
            "item/commandExecution/requestApproval" => {
                let command = p.get("command").and_then(Value::as_str).or_else(|| item.get("command").and_then(Value::as_str)).unwrap_or("");
                let cwd = p.get("cwd").and_then(Value::as_str).or_else(|| item.get("cwd").and_then(Value::as_str)).unwrap_or("");
                let mut input = json!({"command": command, "cwd": cwd});
                if let Some(r) = p.get("reason").and_then(Value::as_str).filter(|r| !r.is_empty()) {
                    input["reason"] = json!(r);
                }
                Some(("Bash".into(), input, json!({"decision": "accept"}), decline_cmd, p.get("itemId").and_then(Value::as_str).map(str::to_string)))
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
                Some((tool, input, json!({"decision": "accept"}), decline_cmd, p.get("itemId").and_then(Value::as_str).map(str::to_string)))
            }
            "mcpServer/elicitation/request" => {
                let meta = p.get("_meta").or_else(|| p.get("meta")).cloned().unwrap_or(Value::Null);
                let decline = json!({"action": "decline", "content": null, "_meta": null});
                if let (Some("mcp_tool_call"), Some(name)) =
                    (meta.get("codex_approval_kind").and_then(Value::as_str), meta.get("tool_name").and_then(Value::as_str))
                {
                    let server = p.get("serverName").and_then(Value::as_str).unwrap_or("mcp");
                    Some((
                        format!("mcp__{server}__{name}"),
                        meta.get("tool_params").cloned().unwrap_or_else(|| json!({})),
                        json!({"action": "accept", "content": {}, "_meta": null}),
                        decline,
                        None,
                    ))
                } else {
                    self.answer(&id, &decline);
                    return;
                }
            }
            "item/permissions/requestApproval" => {
                self.answer(&id, &json!({"permissions": {}, "scope": "turn"}));
                return;
            }
            "execCommandApproval" | "applyPatchApproval" => {
                self.answer(&id, &json!({"decision": "denied"}));
                return;
            }
            _ => None,
        };
        let Some((tool, input, accept, decline, tool_use_id)) = ask else {
            let _ = self.proc_tx.send(ProcMsg::Write(
                self.gen,
                json!({"id": id, "error": {"code": -32601, "message": format!("Hive5 does not support the request {method}")}}),
            ));
            return;
        };
        let d = self.d.clone();
        let sid = self.s.id.clone();
        let tx = self.proc_tx.clone();
        let gen = self.gen;
        tokio::spawn(async move {
            let answer = d.permission_request(&sid, tool, input, tool_use_id).await;
            let result = match answer {
                ApprovalAnswer::Allow { .. } => accept,
                ApprovalAnswer::Deny { .. } => decline,
            };
            let _ = tx.send(ProcMsg::Write(gen, json!({"id": id, "result": result})));
        });
    }

    fn answer(&self, id: &Value, result: &Value) {
        let _ = self.proc_tx.send(ProcMsg::Write(self.gen, json!({"id": id, "result": result})));
    }
}

fn codex_input(blocks: Vec<Value>) -> Vec<Value> {
    blocks
        .into_iter()
        .filter_map(|b| match b.get("type").and_then(Value::as_str) {
            Some("text") => Some(json!({"type": "text", "text": b.get("text").cloned().unwrap_or_default(), "text_elements": []})),
            Some("image") => b.get("path").cloned().map(|path| json!({"type": "localImage", "path": path})),
            _ => None,
        })
        .collect()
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
