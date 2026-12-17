use tauri::AppHandle;
#[cfg(desktop)]
use tauri::Manager;

use crate::error::CommandResult;
use crate::ipc::LocalServerStatus;

#[cfg(mobile)]
use super::unsupported;

#[tauri::command]
#[specta::specta]
pub async fn local_server_status(app: AppHandle) -> CommandResult<LocalServerStatus> {
    #[cfg(desktop)]
    {
        let dir = crate::local_server::app_dir(&app)?;
        Ok(crate::local_server::status(&app.state::<crate::local_server::LocalServerManager>(), &dir).await)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("A local server")
    }
}

#[tauri::command]
#[specta::specta]
pub async fn local_server_start(app: AppHandle) -> CommandResult<LocalServerStatus> {
    #[cfg(desktop)]
    {
        use tauri::Emitter;
        let dir = crate::local_server::app_dir(&app)?;
        let emitter = app.clone();
        let progress = move |event: crate::local_server::LocalServerProgress| {
            let _ = emitter.emit(crate::local_server::PROGRESS_EVENT, event);
        };
        crate::local_server::start(&app.state::<crate::local_server::LocalServerManager>(), &dir, &progress).await
    }
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("A local server")
    }
}

#[tauri::command]
#[specta::specta]
pub async fn local_server_stop(app: AppHandle) -> CommandResult<LocalServerStatus> {
    #[cfg(desktop)]
    {
        let dir = crate::local_server::app_dir(&app)?;
        crate::local_server::stop(&app.state::<crate::local_server::LocalServerManager>(), &dir).await
    }
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("A local server")
    }
}

#[tauri::command]
#[specta::specta]
pub async fn local_server_setup_token(app: AppHandle) -> CommandResult<Option<String>> {
    #[cfg(desktop)]
    {
        let dir = crate::local_server::app_dir(&app)?;
        crate::local_server::setup_token(&dir).await
    }
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("A local server")
    }
}
