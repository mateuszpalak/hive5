use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use super::{SETTINGS_FILE, TOKEN_KEY, TOKEN_ORIGIN_KEY};
use crate::error::{CommandError, CommandResult};
use crate::ipc::CoreSettings;
use crate::webview_guard::ServerOrigin;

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

fn write_key(key: &str, value: &str) -> CommandResult<()> {
    crate::secure::set(key, value).map_err(|e| CommandError::io(format!("Could not save the device token in the keychain: {}", e.message())))
}

fn read_key(key: &str) -> CommandResult<Option<String>> {
    crate::secure::get(key).map_err(|e| CommandError::io(format!("Could not read the device token from the keychain: {}", e.message())))
}

pub(super) fn store_token(token: &str, origin: &str) -> CommandResult<()> {
    write_key(TOKEN_KEY, token)?;
    write_key(TOKEN_ORIGIN_KEY, origin)
}

pub(super) fn is_current_pairing(token: &str, origin: &str) -> CommandResult<bool> {
    Ok(read_key(TOKEN_KEY)?.as_deref() == Some(token) && read_key(TOKEN_ORIGIN_KEY)?.as_deref() == Some(origin))
}

pub(super) fn load_token_for(origin: &str, configured_server: Option<&str>) -> CommandResult<String> {
    let token = read_key(TOKEN_KEY)?.ok_or_else(|| CommandError::invalid("This device is not paired: pair it in Settings → Devices"))?;
    let recorded = read_key(TOKEN_ORIGIN_KEY)?;
    require_token_origin(recorded.as_deref(), configured_server, origin)?;
    if recorded.is_none() {
        write_key(TOKEN_ORIGIN_KEY, origin)?;
    }
    Ok(token)
}

pub(super) fn require_token_origin(recorded: Option<&str>, configured_server: Option<&str>, wanted: &str) -> CommandResult<()> {
    let paired = recorded.map(str::to_owned).or_else(|| Some(ServerOrigin::parse(configured_server?)?.http));
    match paired {
        Some(origin) if origin == wanted => Ok(()),
        Some(origin) => Err(CommandError::not_allowed(format!("This device is paired with {origin}, not with {wanted}: pair it again in Settings → Devices"))),
        None => Err(CommandError::not_allowed(format!("This device is not paired with {wanted}: pair it again in Settings → Devices"))),
    }
}

pub(super) fn delete_token() -> CommandResult<()> {
    crate::secure::delete(TOKEN_KEY)?;
    crate::secure::delete(TOKEN_ORIGIN_KEY)
}

pub fn has_token() -> bool {
    matches!(read_key(TOKEN_KEY), Ok(Some(_)))
}
