//! Hive5 desktop shell. The UI is the `apps/web` build; this crate only adds native glue:
//! deep links (`hive5://`), loopback login listener, OS keychain for the session token,
//! notifications, tray with unread badge, single instance, auto-update through the server (`updates.rs`), and the Hive5 Core sidecar
//! (local agent runtime + device runner, see `core.rs`).

use tauri::{AppHandle, Manager};

#[cfg(desktop)]
mod auth_listener;
#[cfg(desktop)]
mod core;
#[cfg(desktop)]
mod host_metrics;
#[cfg(desktop)]
mod secure;
#[cfg(desktop)]
mod tray;
#[cfg(desktop)]
mod updates;
mod webview_guard;

const MAIN_WINDOW: &str = "main";

/// Bring the main window to the front (deep link, tray click, second instance).
pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

// ---- commands available on every platform (mobile gets graceful fallbacks) ---------------------

/// Keychain keys the web UI may use. Everything else (e.g. `runner.deviceToken`, which only the
/// Rust side hands to hive-core) is out of reach of scripts in the webview.
const WEBVIEW_SECURE_KEYS: &[&str] = &["session.token"];

fn webview_key(key: &str) -> Result<(), String> {
    if WEBVIEW_SECURE_KEYS.contains(&key) {
        Ok(())
    } else {
        Err(format!("klucz „{key}” nie jest dostępny dla interfejsu"))
    }
}

#[tauri::command]
fn secure_get(key: String) -> Result<Option<String>, String> {
    webview_key(&key)?;
    #[cfg(desktop)]
    return secure::get(&key);
    #[cfg(mobile)]
    {
        let _ = key;
        Err("keychain not available on this platform".into())
    }
}

#[tauri::command]
fn secure_set(key: String, value: String) -> Result<(), String> {
    webview_key(&key)?;
    #[cfg(desktop)]
    return secure::set(&key, &value);
    #[cfg(mobile)]
    {
        let _ = (key, value);
        Err("keychain not available on this platform".into())
    }
}

#[tauri::command]
fn secure_delete(key: String) -> Result<(), String> {
    webview_key(&key)?;
    #[cfg(desktop)]
    return secure::delete(&key);
    #[cfg(mobile)]
    {
        let _ = key;
        Err("keychain not available on this platform".into())
    }
}

/// Start a one-shot HTTP listener on 127.0.0.1 for the Google login redirect; returns its port.
/// The callback URL is emitted to the webview as the `auth-callback` event.
#[tauri::command]
fn start_auth_listener(app: AppHandle) -> Result<u16, String> {
    #[cfg(desktop)]
    return auth_listener::start(app);
    #[cfg(mobile)]
    {
        let _ = app;
        Err("loopback login not available on mobile; use the deep link".into())
    }
}

/// Open a link outside the app (system browser / mail client): `https:`, `mailto:`, and plain
/// `http:` only for loopback or the configured server (see `webview_guard::external_open_allowed`).
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    webview_guard::open_external(&app, &url)
}

/// Check that an address is a Hive5 server (`GET /auth/config`) before the UI saves it; the
/// webview's CSP only reaches the server it is already configured for.
#[tauri::command]
async fn probe_server(url: String) -> Result<(), String> {
    #[cfg(desktop)]
    return webview_guard::probe_server(&url).await;
    #[cfg(mobile)]
    {
        let _ = url;
        Err("probe not available on this platform".into())
    }
}

/// Unread counter → tray tooltip/title (the dock/taskbar badge is set from JS).
#[tauri::command]
fn set_unread(app: AppHandle, count: u32) {
    #[cfg(desktop)]
    {
        tray::set_unread(&app, count);
    }
    #[cfg(mobile)]
    let _ = (app, count);
}

// ---- Hive5 Core sidecar (desktop only; mobile reports "unavailable") -----------------------------

#[cfg(mobile)]
const NO_CORE: &str = "Hive5 Core nie jest dostępny na tym urządzeniu";

/// Daemon availability, connection, version and the app's core settings.
#[tauri::command]
async fn core_info(app: AppHandle) -> Result<serde_json::Value, String> {
    #[cfg(desktop)]
    {
        let mgr = app.state::<core::CoreManager>();
        return serde_json::to_value(mgr.info(&app).await).map_err(|e| e.to_string());
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Ok(serde_json::json!({ "installed": false, "connected": false, "error": NO_CORE }))
    }
}

/// Connect to (or start) the local daemon.
#[tauri::command]
async fn core_start(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let mgr = app.state::<core::CoreManager>();
        return mgr.ensure(&app).await.map(|_| ());
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(NO_CORE.into())
    }
}

/// Stop the local daemon (`drain` = let running agent turns finish).
#[tauri::command]
async fn core_stop(app: AppHandle, drain: Option<bool>) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let mgr = app.state::<core::CoreManager>();
        return mgr.stop(drain.unwrap_or(true)).await;
    }
    #[cfg(mobile)]
    {
        let _ = (app, drain);
        Err(NO_CORE.into())
    }
}

/// Allow-listed JSON-RPC call to the daemon (HIVE-CORE.md §12). Errors keep code/message/data.
#[tauri::command]
async fn core_call(app: AppHandle, method: String, params: Option<serde_json::Value>) -> Result<serde_json::Value, serde_json::Value> {
    #[cfg(desktop)]
    {
        if !core::method_allowed(&method) {
            return Err(serde_json::json!({ "code": -32601, "message": format!("Metoda {method} jest niedostępna z aplikacji") }));
        }
        let mgr = app.state::<core::CoreManager>();
        return mgr.call(&app, &method, params.unwrap_or(serde_json::Value::Null)).await.map_err(|e| serde_json::to_value(e).unwrap_or_default());
    }
    #[cfg(mobile)]
    {
        let _ = (app, method, params);
        Err(serde_json::json!({ "code": -32007, "message": NO_CORE }))
    }
}

/// Start/refresh the device runner; a new device token is stored in the OS keychain first.
#[tauri::command]
async fn core_runner_configure(app: AppHandle, input: serde_json::Value) -> Result<serde_json::Value, serde_json::Value> {
    #[cfg(desktop)]
    {
        let input: core::RunnerConfigureInput = serde_json::from_value(input).map_err(|e| serde_json::json!({ "code": -32602, "message": e.to_string() }))?;
        let mgr = app.state::<core::CoreManager>();
        return core::configure_runner(&app, &mgr, input).await.map_err(|e| serde_json::to_value(e).unwrap_or_default());
    }
    #[cfg(mobile)]
    {
        let _ = (app, input);
        Err(serde_json::json!({ "code": -32007, "message": NO_CORE }))
    }
}

/// Stop sharing this device (`forget` also removes the device token from the keychain).
#[tauri::command]
async fn core_runner_disable(app: AppHandle, forget: Option<bool>) -> Result<serde_json::Value, serde_json::Value> {
    #[cfg(desktop)]
    {
        let mgr = app.state::<core::CoreManager>();
        return core::disable_runner(&app, &mgr, forget.unwrap_or(false)).await.map_err(|e| serde_json::to_value(e).unwrap_or_default());
    }
    #[cfg(mobile)]
    {
        let _ = (app, forget);
        Err(serde_json::json!({ "code": -32007, "message": NO_CORE }))
    }
}

/// New terminal (default shell) in a mapped local project directory.
#[tauri::command]
async fn core_terminal_start(app: AppHandle, input: serde_json::Value) -> Result<serde_json::Value, serde_json::Value> {
    #[cfg(desktop)]
    {
        let input: core::TerminalStartInput = serde_json::from_value(input).map_err(|e| serde_json::json!({ "code": -32602, "message": e.to_string() }))?;
        let mgr = app.state::<core::CoreManager>();
        return core::start_terminal(&app, &mgr, input).await.map_err(|e| serde_json::to_value(e).unwrap_or_default());
    }
    #[cfg(mobile)]
    {
        let _ = (app, input);
        Err(serde_json::json!({ "code": -32601, "message": NO_CORE }))
    }
}

/// Is a device token stored in the keychain?
#[tauri::command]
fn core_runner_paired() -> bool {
    #[cfg(desktop)]
    return core::has_token();
    #[cfg(mobile)]
    false
}

/// "Działaj w tle po zamknięciu aplikacji".
#[tauri::command]
fn core_set_keep_running(app: AppHandle, keep: bool) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let mut s = core::load_settings(&app);
        s.keep_running = keep;
        core::save_settings(&app, &s)
    }
    #[cfg(mobile)]
    {
        let _ = (app, keep);
        Err(NO_CORE.into())
    }
}

/// Local Claude Code login of this computer (`claude auth status --json`).
#[tauri::command]
async fn claude_status() -> Result<serde_json::Value, String> {
    #[cfg(desktop)]
    return serde_json::to_value(core::claude_status().await).map_err(|e| e.to_string());
    #[cfg(mobile)]
    Ok(serde_json::json!({ "installed": false, "loggedIn": false, "error": NO_CORE }))
}

/// Folder picker (project → local repository). Returns null when cancelled.
#[tauri::command]
async fn pick_folder(app: AppHandle, title: Option<String>) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        let (tx, rx) = tokio::sync::oneshot::channel();
        let mut dialog = app.dialog().file();
        if let Some(t) = title {
            dialog = dialog.set_title(t);
        }
        dialog.pick_folder(move |folder| {
            let _ = tx.send(folder.and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned()));
        });
        rx.await.map_err(|e| e.to_string())
    }
    #[cfg(mobile)]
    {
        let _ = (app, title);
        Err(NO_CORE.into())
    }
}

/// Check that a path is a local git repository (project mapping).
#[tauri::command]
fn check_repo_path(path: String) -> Result<(), String> {
    #[cfg(desktop)]
    return core::validate_repo_path(&path);
    #[cfg(mobile)]
    {
        let _ = path;
        Err(NO_CORE.into())
    }
}

/// CPU, RAM and battery of this computer for the status bar (polled while the window is visible).
#[tauri::command]
async fn host_metrics() -> Result<serde_json::Value, String> {
    #[cfg(desktop)]
    return serde_json::to_value(host_metrics::read().await?).map_err(|e| e.to_string());
    #[cfg(mobile)]
    Err(NO_CORE.to_string())
}

/// Name and OS of this computer (prefills the device name when pairing).
#[tauri::command]
fn device_info() -> serde_json::Value {
    serde_json::json!({ "hostname": hostname(), "os": std::env::consts::OS, "arch": std::env::consts::ARCH })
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

/// Check for an app update through the configured Hive5 server (or the build-time endpoint).
/// Returns `{ version, notes }` or null when the app is up to date. `channel` (PLQ-436): `stable`
/// (default) or `preview`; anything else is refused by deserialization.
#[tauri::command]
async fn app_update_check(app: AppHandle, server_url: String, channel: Option<updates::UpdateChannel>) -> Result<Option<serde_json::Value>, String> {
    #[cfg(desktop)]
    {
        let info = updates::check(&app, &server_url, channel.unwrap_or_default()).await?;
        info.map(|i| serde_json::to_value(i).map_err(|e| e.to_string())).transpose()
    }
    #[cfg(mobile)]
    {
        let _ = (app, server_url, channel);
        Ok(None)
    }
}

/// Download and install the update found by the last `app_update_check` (signature-verified).
#[tauri::command]
async fn app_update_install(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        updates::install(&app).await
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(NO_CORE.into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[allow(clippy::expect_used)] // without a built app there is no window and no runtime: aborting is the only option
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        // Must be the first plugin. With the "deep-link" feature, hive5:// URLs passed to a second
        // instance (Linux/Windows) are forwarded to the deep-link plugin of the running one.
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
                show_main_window(app);
            }))
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_dialog::init())
            .manage(core::CoreManager::default())
            .manage(updates::PendingUpdate::default());
    }

    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            secure_get,
            secure_set,
            secure_delete,
            start_auth_listener,
            open_external,
            probe_server,
            set_unread,
            core_info,
            core_start,
            core_stop,
            core_call,
            core_runner_configure,
            core_runner_disable,
            core_runner_paired,
            core_terminal_start,
            core_set_keep_running,
            claude_status,
            pick_folder,
            check_repo_path,
            device_info,
            host_metrics,
            app_update_check,
            app_update_install
        ])
        .setup(|app| {
            // the main window is `create: false` in tauri.conf.json: built here with the CSP,
            // navigation and new-window guards (webview_guard.rs)
            webview_guard::build_window(app.handle(), MAIN_WINDOW)?;
            #[cfg(desktop)]
            {
                // Register hive5:// at runtime too (needed for `tauri dev` and AppImage on Linux,
                // and for unbundled runs on Windows). macOS registers via Info.plist when bundled.
                #[cfg(any(target_os = "linux", windows))]
                {
                    use tauri_plugin_deep_link::DeepLinkExt;
                    if let Err(err) = app.deep_link().register_all() {
                        log::warn!("deep link registration failed: {err}");
                    }
                }
                tray::create(app.handle())?;
                // The main window starts hidden (`visible: false`) and the web UI shows it once the
                // startup splash is in place, so the first visible frame is never a blank webview.
                // Safety net in case the page never gets that far (broken bundle, stuck webview);
                // it polls, so a window that was shown and then sent to the tray is left alone.
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    for _ in 0..40 {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                        match handle.get_webview_window(MAIN_WINDOW) {
                            Some(window) if window.is_visible().unwrap_or(true) => return,
                            Some(_) => {}
                            None => return,
                        }
                    }
                    show_main_window(&handle);
                });
                // local agent runtime / device runner (no-op when the sidecar is missing in dev)
                tauri::async_runtime::spawn(core::on_app_start(app.handle().clone()));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Hive5 running in the tray (like a chat app); quit from the tray.
            #[cfg(desktop)]
            {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    if window.label() == MAIN_WINDOW {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
            #[cfg(mobile)]
            let _ = (window, event);
        })
        .build(tauri::generate_context!())
        .expect("error while building Hive5")
        .run(|app, event| {
            // quitting: stop the daemon unless it keeps running in the background
            #[cfg(desktop)]
            {
                if let tauri::RunEvent::Exit = event {
                    tauri::async_runtime::block_on(core::on_app_exit(app));
                }
            }
            // macOS: clicking the dock icon re-opens the hidden window.
            #[cfg(target_os = "macos")]
            {
                if let tauri::RunEvent::Reopen { .. } = event {
                    show_main_window(app);
                }
            }
            #[cfg(not(any(target_os = "macos", desktop)))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn webview_cannot_reach_the_device_token() {
        assert!(super::webview_key("session.token").is_ok());
        assert!(super::webview_key("runner.deviceToken").is_err());
        assert!(super::webview_key("anything").is_err());
    }
}
