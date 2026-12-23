use std::path::Path;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::AppHandle;

use super::{
    decode, delete_token, is_current_pairing, load_settings, load_token_for, save_settings, store_token, CoreManager, Method, MAX_ID_LEN, MAX_TERMINAL_INPUT,
};
use crate::error::{CommandError, CommandResult};
use crate::ipc::{
    ApprovalDecision, AttachMode, CoreAttachment, CoreRunnerInfo, CoreSessionKind, DeviceHerdrSettings, LocalCoreSession, LocalHerdrStatus,
    RunnerConfigureInput, TerminalStartInput,
};
use crate::webview_guard::ServerOrigin;

pub(super) fn checked_id<'a>(what: &str, id: &'a str) -> CommandResult<&'a str> {
    if id.is_empty() || id.len() > MAX_ID_LEN || id.chars().any(char::is_control) {
        return Err(CommandError::invalid(format!("Invalid id ({what})")));
    }
    Ok(id)
}

#[derive(Deserialize)]
struct RunnerReply {
    runner: CoreRunnerInfo,
}

#[derive(Deserialize)]
struct SessionsReply {
    sessions: Vec<LocalCoreSession>,
}

#[derive(Deserialize)]
struct SessionReply {
    session: LocalCoreSession,
}

#[derive(Deserialize)]
pub(super) struct TextReply {
    pub(super) text: String,
}

#[derive(Deserialize)]
struct HerdrReply {
    herdr: LocalHerdrStatus,
}

pub async fn runner_status(app: &AppHandle, mgr: &CoreManager) -> CommandResult<CoreRunnerInfo> {
    let reply: RunnerReply = decode(Method::RunnerStatus, mgr.call(app, Method::RunnerStatus, Value::Null).await?)?;
    Ok(reply.runner)
}

pub async fn herdr_status(app: &AppHandle, mgr: &CoreManager) -> CommandResult<LocalHerdrStatus> {
    let reply: HerdrReply = decode(Method::HerdrStatus, mgr.call(app, Method::HerdrStatus, Value::Null).await?)?;
    Ok(reply.herdr)
}

pub async fn herdr_configure(app: &AppHandle, mgr: &CoreManager, settings: DeviceHerdrSettings) -> CommandResult<LocalHerdrStatus> {
    let params = json!({"export": settings.export, "import": settings.import});
    let reply: HerdrReply = decode(Method::HerdrConfigure, mgr.call(app, Method::HerdrConfigure, params).await?)?;
    Ok(reply.herdr)
}

pub async fn list_sessions(app: &AppHandle, mgr: &CoreManager, include_exited: bool) -> CommandResult<Vec<LocalCoreSession>> {
    let reply: SessionsReply = decode(Method::SessionList, mgr.call(app, Method::SessionList, json!({"includeExited": include_exited})).await?)?;
    Ok(reply.sessions)
}

pub async fn read_transcript(app: &AppHandle, mgr: &CoreManager, session_id: &str) -> CommandResult<String> {
    let params = json!({"sessionId": checked_id("session", session_id)?, "format": "transcript"});
    let reply: TextReply = decode(Method::SessionRead, mgr.call(app, Method::SessionRead, params).await?)?;
    Ok(reply.text)
}

pub async fn attach(app: &AppHandle, mgr: &CoreManager, session_id: &str, mode: AttachMode, force: bool) -> CommandResult<CoreAttachment> {
    let params = json!({"sessionId": checked_id("session", session_id)?, "mode": mode, "force": force});
    decode(Method::SessionAttach, mgr.call(app, Method::SessionAttach, params).await?)
}

pub async fn detach(app: &AppHandle, mgr: &CoreManager, attachment_id: &str) -> CommandResult<()> {
    mgr.call(app, Method::SessionDetach, json!({"attachmentId": checked_id("attachment", attachment_id)?})).await?;
    Ok(())
}

pub async fn approve(app: &AppHandle, mgr: &CoreManager, session_id: &str, request_id: &str, decision: ApprovalDecision) -> CommandResult<LocalCoreSession> {
    let params = json!({
        "sessionId": checked_id("session", session_id)?,
        "requestId": checked_id("approval request", request_id)?,
        "decision": decision,
        "decidedBy": "desktop",
    });
    let reply: SessionReply = decode(Method::SessionApprove, mgr.call(app, Method::SessionApprove, params).await?)?;
    Ok(reply.session)
}

pub async fn terminal_input(app: &AppHandle, mgr: &CoreManager, session_id: &str, data: &str) -> CommandResult<()> {
    if data.len() > MAX_TERMINAL_INPUT {
        return Err(CommandError::invalid("Too many characters at once"));
    }
    mgr.call(app, Method::TerminalInput, json!({"sessionId": checked_id("session", session_id)?, "data": data})).await?;
    Ok(())
}

pub async fn terminal_resize(app: &AppHandle, mgr: &CoreManager, session_id: &str, cols: u16, rows: u16) -> CommandResult<()> {
    let params = json!({"sessionId": checked_id("session", session_id)?, "cols": cols.clamp(20, 400), "rows": rows.clamp(5, 200)});
    mgr.call(app, Method::TerminalResize, params).await?;
    Ok(())
}

pub fn validate_repo_path(path: &str) -> CommandResult<()> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(CommandError::invalid(format!("The path {path} is not absolute")));
    }
    if !p.is_dir() {
        return Err(CommandError::invalid(format!("The directory {path} does not exist")));
    }
    if !p.join(".git").exists() {
        return Err(CommandError::invalid(format!("{path} is not a git repository (no .git)")));
    }
    Ok(())
}

pub fn new_pairing_origin(input: &RunnerConfigureInput) -> CommandResult<Option<String>> {
    let Some(token) = input.device_token.as_deref().filter(|t| !t.is_empty()) else { return Ok(None) };
    let origin = ServerOrigin::parse(&input.server).ok_or_else(|| CommandError::invalid("Invalid server address"))?.http;
    Ok(if is_current_pairing(token, &origin)? { None } else { Some(origin) })
}

pub async fn terminal_cwd(app: &AppHandle, mgr: &CoreManager, session_id: &str) -> CommandResult<Option<String>> {
    let sessions = list_sessions(app, mgr, true).await?;
    Ok(sessions.into_iter().find(|s| s.id == session_id && s.kind == CoreSessionKind::Terminal).map(|s| s.cwd))
}

pub async fn configure_runner(app: &AppHandle, mgr: &CoreManager, input: RunnerConfigureInput) -> CommandResult<CoreRunnerInfo> {
    let origin = ServerOrigin::parse(&input.server).ok_or_else(|| CommandError::invalid("Invalid server address"))?.http;
    for path in input.projects.iter().chain(input.repos.iter()).flat_map(|m| m.values().flatten()) {
        validate_repo_path(path)?;
    }
    let token = match input.device_token.filter(|t| !t.is_empty()) {
        Some(t) => {
            if !t.starts_with("hive_dev_") {
                return Err(CommandError::invalid("Invalid device token"));
            }
            store_token(&t, &origin)?;
            t
        }
        None => load_token_for(&origin, load_settings(app).server.as_deref())?,
    };
    let enable = input.enable.unwrap_or(true);
    let mut params = json!({"server": input.server, "deviceToken": token, "enable": enable});
    if let Some(p) = input.projects {
        params["projects"] = json!(p);
    }
    if let Some(r) = input.repos {
        params["repos"] = json!(r);
    }
    if let Some(n) = input.max_concurrent_runs {
        params["maxConcurrentRuns"] = json!(n);
    }
    let reply: RunnerReply = decode(Method::RunnerConfigure, mgr.call(app, Method::RunnerConfigure, params).await?)?;
    let mut s = load_settings(app);
    s.share_device = enable;
    s.server = Some(input.server);
    save_settings(app, &s)?;
    Ok(reply.runner)
}

pub async fn start_terminal(app: &AppHandle, mgr: &CoreManager, input: TerminalStartInput) -> CommandResult<LocalCoreSession> {
    validate_repo_path(&input.cwd)?;
    let name = input.name.unwrap_or_else(|| "Terminal".into()).chars().take(80).collect::<String>();
    let params = json!({
        "kind": "terminal",
        "name": name,
        "cwd": input.cwd,
        "labels": {"hive.source": "desktop"},
        "terminal": {"cols": input.cols.clamp(20, 400), "rows": input.rows.clamp(5, 200)},
    });
    let reply: SessionReply = decode(Method::SessionStart, mgr.call(app, Method::SessionStart, params).await?)?;
    Ok(reply.session)
}

pub async fn disable_runner(app: &AppHandle, mgr: &CoreManager, forget: bool) -> CommandResult<CoreRunnerInfo> {
    let res = mgr.call(app, Method::RunnerDisable, json!({"forget": forget})).await;
    let mut s = load_settings(app);
    s.share_device = false;
    if forget {
        s.server = None;
        delete_token()?;
    }
    save_settings(app, &s)?;
    let reply: RunnerReply = decode(Method::RunnerDisable, res?)?;
    Ok(reply.runner)
}
