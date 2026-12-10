use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use super::{SETTINGS_FILE, TOKEN_KEY};
use crate::error::{CommandError, CommandResult};
use crate::ipc::CoreSettings;

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(SETTINGS_FILE))
}

pub fn load_settings(app: &AppHandle) -> CoreSettings {
    settings_path(app).and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save_settings(app: &AppHandle, s: &CoreSettings) -> CommandResult<()> {
    let path = settings_path(app).ok_or_else(|| CommandError::io("no app config directory"))?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(s).map_err(|e| CommandError::io(e.to_string()))?)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}

pub(super) fn store_token(token: &str) -> CommandResult<()> {
    crate::secure::set(TOKEN_KEY, token).map_err(|e| CommandError::io(format!("Could not save the device token in the keychain: {}", e.message())))
}

pub(super) fn load_token() -> CommandResult<Option<String>> {
    crate::secure::get(TOKEN_KEY).map_err(|e| CommandError::io(format!("Could not read the device token from the keychain: {}", e.message())))
}

pub(super) fn delete_token() -> CommandResult<()> {
    crate::secure::delete(TOKEN_KEY)
}

pub fn has_token() -> bool {
    matches!(load_token(), Ok(Some(_)))
}
