use tauri::AppHandle;
#[cfg(desktop)]
use tauri::Manager;

#[cfg(mobile)]
use crate::error::CommandError;
use crate::error::CommandResult;
use crate::ipc::{
    ApprovalDecision, AttachMode, CoreAttachment, CoreInfo, CoreRunnerInfo, DeviceHerdrSettings, LocalClaudeStatus, LocalCoreSession, LocalHerdrStatus,
    RepoCloneInput, RepoCloneStarted, RunnerConfigureInput, TerminalStartInput,
};

#[cfg(mobile)]
use super::{no_core, NO_CORE};
#[cfg(desktop)]
use crate::core::{self as hive5_core, CoreManager};

#[tauri::command]
#[specta::specta]
pub async fn core_info(app: AppHandle) -> CommandResult<CoreInfo> {
    #[cfg(desktop)]
    return Ok(app.state::<CoreManager>().info(&app).await);
    #[cfg(mobile)]
    {
        let _ = app;
        Ok(CoreInfo {
            installed: false,
            connected: false,
            socket: String::new(),
            state_dir: String::new(),
            sidecar: None,
            version: None,
            daemon_id: None,
            capabilities: Vec::new(),
            error: Some(NO_CORE.into()),
            settings: crate::ipc::CoreSettings::default(),
        })
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_start(app: AppHandle) -> CommandResult<()> {
    #[cfg(desktop)]
    return app.state::<CoreManager>().ensure(&app).await.map(|_| ());
    #[cfg(mobile)]
    {
        let _ = app;
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_stop(app: AppHandle, drain: Option<bool>) -> CommandResult<()> {
    #[cfg(desktop)]
    return app.state::<CoreManager>().stop(drain.unwrap_or(true)).await;
    #[cfg(mobile)]
    {
        let _ = (app, drain);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub fn core_set_keep_running(app: AppHandle, keep: bool) -> CommandResult<()> {
    #[cfg(desktop)]
    {
        let mut s = hive5_core::load_settings(&app);
        s.keep_running = keep;
        hive5_core::save_settings(&app, &s)
    }
    #[cfg(mobile)]
    {
        let _ = (app, keep);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_runner_status(app: AppHandle) -> CommandResult<CoreRunnerInfo> {
    #[cfg(desktop)]
    return hive5_core::runner_status(&app, &app.state::<CoreManager>()).await;
    #[cfg(mobile)]
    {
        let _ = app;
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_runner_configure(app: AppHandle, input: RunnerConfigureInput) -> CommandResult<CoreRunnerInfo> {
    #[cfg(desktop)]
    {
        if let Some(origin) = hive5_core::new_pairing_origin(&input)? {
            crate::confirm::new_pairing(&app, &origin).await?;
        }
        hive5_core::configure_runner(&app, &app.state::<CoreManager>(), input).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, input);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_runner_disable(app: AppHandle, forget: Option<bool>) -> CommandResult<CoreRunnerInfo> {
    #[cfg(desktop)]
    return hive5_core::disable_runner(&app, &app.state::<CoreManager>(), forget.unwrap_or(false)).await;
    #[cfg(mobile)]
    {
        let _ = (app, forget);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub fn core_runner_paired() -> CommandResult<bool> {
    #[cfg(desktop)]
    return Ok(hive5_core::has_token());
    #[cfg(mobile)]
    Ok(false)
}

#[tauri::command]
#[specta::specta]
pub async fn core_herdr_status(app: AppHandle) -> CommandResult<LocalHerdrStatus> {
    #[cfg(desktop)]
    return hive5_core::herdr_status(&app, &app.state::<CoreManager>()).await;
    #[cfg(mobile)]
    {
        let _ = app;
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_herdr_configure(app: AppHandle, settings: DeviceHerdrSettings) -> CommandResult<LocalHerdrStatus> {
    #[cfg(desktop)]
    return hive5_core::herdr_configure(&app, &app.state::<CoreManager>(), settings).await;
    #[cfg(mobile)]
    {
        let _ = (app, settings);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_session_list(app: AppHandle, include_exited: Option<bool>) -> CommandResult<Vec<LocalCoreSession>> {
    #[cfg(desktop)]
    return hive5_core::list_sessions(&app, &app.state::<CoreManager>(), include_exited.unwrap_or(false)).await;
    #[cfg(mobile)]
    {
        let _ = (app, include_exited);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_session_transcript(app: AppHandle, session_id: String) -> CommandResult<String> {
    #[cfg(desktop)]
    return hive5_core::read_transcript(&app, &app.state::<CoreManager>(), &session_id).await;
    #[cfg(mobile)]
    {
        let _ = (app, session_id);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_session_approve(app: AppHandle, session_id: String, request_id: String, decision: ApprovalDecision) -> CommandResult<LocalCoreSession> {
    #[cfg(desktop)]
    return hive5_core::approve(&app, &app.state::<CoreManager>(), &session_id, &request_id, decision).await;
    #[cfg(mobile)]
    {
        let _ = (app, session_id, request_id, decision);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_session_attach(app: AppHandle, session_id: String, mode: AttachMode, force: bool) -> CommandResult<CoreAttachment> {
    #[cfg(desktop)]
    {
        let mgr = app.state::<CoreManager>();
        if mode == AttachMode::Control {
            if let Some(cwd) = hive5_core::terminal_cwd(&app, &mgr, &session_id).await? {
                crate::confirm::terminal_folder(&app, &cwd).await?;
                crate::confirm::grant_terminal(&app, &session_id).await;
            }
        }
        hive5_core::attach(&app, &mgr, &session_id, mode, force).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, session_id, mode, force);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_session_detach(app: AppHandle, attachment_id: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return hive5_core::detach(&app, &app.state::<CoreManager>(), &attachment_id).await;
    #[cfg(mobile)]
    {
        let _ = (app, attachment_id);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_terminal_start(app: AppHandle, input: TerminalStartInput) -> CommandResult<LocalCoreSession> {
    #[cfg(desktop)]
    {
        hive5_core::validate_repo_path(&input.cwd)?;
        crate::confirm::terminal_folder(&app, &input.cwd).await?;
        let session = hive5_core::start_terminal(&app, &app.state::<CoreManager>(), input).await?;
        crate::confirm::grant_terminal(&app, &session.id).await;
        Ok(session)
    }
    #[cfg(mobile)]
    {
        let _ = (app, input);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_terminal_input(app: AppHandle, session_id: String, data: String) -> CommandResult<()> {
    #[cfg(desktop)]
    {
        crate::confirm::require_terminal(&app, &session_id).await?;
        hive5_core::terminal_input(&app, &app.state::<CoreManager>(), &session_id, &data).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, session_id, data);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_terminal_resize(app: AppHandle, session_id: String, cols: u16, rows: u16) -> CommandResult<()> {
    #[cfg(desktop)]
    return hive5_core::terminal_resize(&app, &app.state::<CoreManager>(), &session_id, cols, rows).await;
    #[cfg(mobile)]
    {
        let _ = (app, session_id, cols, rows);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn claude_status() -> CommandResult<LocalClaudeStatus> {
    #[cfg(desktop)]
    return Ok(hive5_core::claude_status().await);
    #[cfg(mobile)]
    Ok(LocalClaudeStatus { error: Some(NO_CORE.into()), ..Default::default() })
}

#[tauri::command]
#[specta::specta]
pub async fn claude_login(app: AppHandle) -> CommandResult<LocalClaudeStatus> {
    #[cfg(desktop)]
    {
        hive5_core::claude_login().await?;
        hive5_core::report_providers(&app.state::<CoreManager>()).await;
        Ok(hive5_core::claude_status().await)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(CommandError::unsupported(NO_CORE))
    }
}

#[tauri::command]
#[specta::specta]
pub fn claude_login_cancel() -> CommandResult<bool> {
    #[cfg(desktop)]
    return Ok(hive5_core::claude_login_cancel());
    #[cfg(mobile)]
    Ok(false)
}

#[tauri::command]
#[specta::specta]
pub fn check_repo_path(path: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return hive5_core::validate_repo_path(&path);
    #[cfg(mobile)]
    {
        let _ = path;
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_repo_clone(app: AppHandle, input: RepoCloneInput) -> CommandResult<RepoCloneStarted> {
    #[cfg(desktop)]
    return hive5_core::clone_repo(&app, &app.state::<CoreManager>(), input).await;
    #[cfg(mobile)]
    {
        let _ = (app, input);
        no_core()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn core_repo_clone_cancel(app: AppHandle, clone_id: String) -> CommandResult<bool> {
    #[cfg(desktop)]
    return hive5_core::cancel_clone(&app, &app.state::<CoreManager>(), &clone_id).await;
    #[cfg(mobile)]
    {
        let _ = (app, clone_id);
        no_core()
    }
}
