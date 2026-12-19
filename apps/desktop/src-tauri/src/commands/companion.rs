use tauri::AppHandle;

use crate::error::CommandResult;
use crate::ipc::{CompanionLook, CompanionSettings};

#[cfg(mobile)]
use super::unsupported;

#[cfg(mobile)]
const COMPANION: &str = "The Guide companion";

#[tauri::command]
#[specta::specta]
pub fn companion_status(app: AppHandle) -> CommandResult<CompanionSettings> {
    #[cfg(desktop)]
    return Ok(crate::companion::settings(&app));
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported(COMPANION)
    }
}

#[tauri::command]
#[specta::specta]
pub fn companion_configure(app: AppHandle, settings: CompanionSettings) -> CommandResult<CompanionSettings> {
    #[cfg(desktop)]
    return crate::companion::configure(&app, settings);
    #[cfg(mobile)]
    {
        let _ = (app, settings);
        unsupported(COMPANION)
    }
}

#[tauri::command]
#[specta::specta]
pub fn companion_reset_position(app: AppHandle) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::companion::reset_position(&app);
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported(COMPANION)
    }
}

#[tauri::command]
#[specta::specta]
pub fn companion_set_look(app: AppHandle, look: CompanionLook) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::companion::set_look(&app, look);
    #[cfg(mobile)]
    {
        let _ = (app, look);
        unsupported(COMPANION)
    }
}

#[tauri::command]
#[specta::specta]
pub fn companion_look(app: AppHandle) -> CommandResult<CompanionLook> {
    #[cfg(desktop)]
    return Ok(crate::companion::look(&app));
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported(COMPANION)
    }
}

#[tauri::command]
#[specta::specta]
pub fn companion_open_guide(app: AppHandle) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::companion::toggle_guide_chat(&app);
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported(COMPANION)
    }
}

#[tauri::command]
#[specta::specta]
pub fn guide_chat_close(app: AppHandle) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::companion::close_guide_chat(&app);
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported(COMPANION)
    }
}

#[tauri::command]
#[specta::specta]
pub fn guide_chat_open_in_app(app: AppHandle, path: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::companion::open_in_app(&app, &path);
    #[cfg(mobile)]
    {
        let _ = (app, path);
        unsupported(COMPANION)
    }
}
