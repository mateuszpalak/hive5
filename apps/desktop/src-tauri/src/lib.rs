//! Hive desktop shell. The UI is the `apps/web` build; this crate only adds native glue:
//! deep links (`hive://`), loopback login listener, OS keychain for the session token,
//! notifications, tray with unread badge, single instance, auto-update.

use tauri::{AppHandle, Manager};

#[cfg(desktop)]
mod auth_listener;
#[cfg(desktop)]
mod secure;
#[cfg(desktop)]
mod tray;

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

#[tauri::command]
fn secure_get(key: String) -> Result<Option<String>, String> {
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        // Must be the first plugin. With the "deep-link" feature, hive:// URLs passed to a second
        // instance (Linux/Windows) are forwarded to the deep-link plugin of the running one.
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
                show_main_window(app);
            }))
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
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
            set_unread
        ])
        .setup(|app| {
            #[cfg(desktop)]
            {
                // Register hive:// at runtime too (needed for `tauri dev` and AppImage on Linux,
                // and for unbundled runs on Windows). macOS registers via Info.plist when bundled.
                #[cfg(any(target_os = "linux", windows))]
                {
                    use tauri_plugin_deep_link::DeepLinkExt;
                    if let Err(err) = app.deep_link().register_all() {
                        log::warn!("deep link registration failed: {err}");
                    }
                }
                tray::create(app.handle())?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Hive running in the tray (like a chat app); quit from the tray.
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
        .expect("error while building Hive")
        .run(|app, event| {
            // macOS: clicking the dock icon re-opens the hidden window.
            #[cfg(target_os = "macos")]
            {
                if let tauri::RunEvent::Reopen { .. } = event {
                    show_main_window(app);
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
