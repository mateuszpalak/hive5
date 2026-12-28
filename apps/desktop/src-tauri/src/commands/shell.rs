use tauri::{AppHandle, Manager};

#[cfg(desktop)]
use crate::error::CommandError;
use crate::error::CommandResult;
use crate::ipc::{AppUpdateInfo, AppUpdateMethod, HostMetrics, LocalDeviceInfo, SecureKey, UpdateChannel};

#[cfg(mobile)]
use super::unsupported;

#[tauri::command]
#[specta::specta]
pub fn secure_get(key: SecureKey) -> CommandResult<Option<String>> {
    #[cfg(desktop)]
    return crate::secure::get(key.as_str());
    #[cfg(mobile)]
    {
        let _ = key;
        unsupported("The keychain")
    }
}

#[tauri::command]
#[specta::specta]
pub fn secure_set(key: SecureKey, value: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::secure::set(key.as_str(), &value);
    #[cfg(mobile)]
    {
        let _ = (key, value);
        unsupported("The keychain")
    }
}

#[tauri::command]
#[specta::specta]
pub fn secure_delete(key: SecureKey) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::secure::delete(key.as_str());
    #[cfg(mobile)]
    {
        let _ = key;
        unsupported("The keychain")
    }
}

#[tauri::command]
#[specta::specta]
pub fn start_auth_listener(app: AppHandle) -> CommandResult<u16> {
    #[cfg(desktop)]
    return crate::auth_listener::start(app);
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("Sign-in through the system browser")
    }
}

#[tauri::command]
#[specta::specta]
pub fn open_external(app: AppHandle, url: String) -> CommandResult<()> {
    crate::webview_guard::open_external(&app, &url)
}

#[tauri::command]
#[specta::specta]
pub async fn probe_server(url: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::webview_guard::probe_server(&url).await;
    #[cfg(mobile)]
    {
        let _ = url;
        unsupported("Checking the server")
    }
}

#[tauri::command]
#[specta::specta]
pub fn set_unread(app: AppHandle, count: u32) -> CommandResult<()> {
    #[cfg(desktop)]
    crate::tray::set_unread(&app, count);
    #[cfg(mobile)]
    let _ = (app, count);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn set_locale(app: AppHandle, locale: crate::i18n::AppLocale) -> CommandResult<()> {
    app.state::<crate::i18n::ShellLocale>().set(locale);
    #[cfg(desktop)]
    crate::tray::apply_locale(&app).map_err(|e| CommandError::io(e.to_string()))?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn app_window_reveal(app: AppHandle, source: crate::startup::RevealSource) -> CommandResult<()> {
    crate::startup::reveal(&app, source.as_str());
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn pick_folder(app: AppHandle, title: Option<String>) -> CommandResult<Option<String>> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        let (tx, rx) = tokio::sync::oneshot::channel();
        let title = title.unwrap_or_else(|| app.state::<crate::i18n::ShellLocale>().strings().pick_folder.to_owned());
        let dialog = app.dialog().file().set_title(title);
        dialog.pick_folder(move |folder| {
            let _ = tx.send(folder.and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned()));
        });
        rx.await.map_err(|e| CommandError::io(e.to_string()))
    }
    #[cfg(mobile)]
    {
        let _ = (app, title);
        unsupported("Picking a folder")
    }
}

#[tauri::command]
#[specta::specta]
pub async fn host_metrics() -> CommandResult<HostMetrics> {
    #[cfg(desktop)]
    return crate::host_metrics::read().await;
    #[cfg(mobile)]
    unsupported("Computer load")
}

#[tauri::command]
#[specta::specta]
pub fn device_info() -> CommandResult<LocalDeviceInfo> {
    Ok(LocalDeviceInfo { hostname: hostname(), os: std::env::consts::OS.into(), arch: std::env::consts::ARCH.into() })
}

fn hostname() -> Option<String> {
    let clean = |s: String| Some(s.trim().to_string()).filter(|s| !s.is_empty());
    #[cfg(target_os = "macos")]
    if let Ok(out) = std::process::Command::new("scutil").args(["--get", "ComputerName"]).output() {
        if let Some(n) = clean(String::from_utf8_lossy(&out.stdout).into_owned()) {
            return Some(n);
        }
    }
    if let Some(n) = std::env::var("COMPUTERNAME").ok().and_then(clean) {
        return Some(n);
    }
    if let Some(n) = std::fs::read_to_string("/etc/hostname").ok().and_then(clean) {
        return Some(n);
    }
    std::process::Command::new("hostname").output().ok().and_then(|o| clean(String::from_utf8_lossy(&o.stdout).into_owned()))
}

#[tauri::command]
#[specta::specta]
pub fn app_update_method() -> CommandResult<AppUpdateMethod> {
    #[cfg(desktop)]
    return Ok(crate::install_source::update_method());
    #[cfg(mobile)]
    Ok(AppUpdateMethod::InApp)
}

#[tauri::command]
#[specta::specta]
pub async fn app_update_check(app: AppHandle, server_url: String, channel: Option<UpdateChannel>) -> CommandResult<Option<AppUpdateInfo>> {
    #[cfg(desktop)]
    return crate::updates::check(&app, &server_url, channel.unwrap_or_default()).await;
    #[cfg(mobile)]
    {
        let _ = (app, server_url, channel);
        Ok(None)
    }
}

#[tauri::command]
#[specta::specta]
pub async fn app_update_install(app: AppHandle) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::updates::install(&app).await;
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("Updating the app")
    }
}
