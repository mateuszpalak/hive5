//! Hive5 desktop shell. The UI is the `apps/web` build; this crate only adds native glue:
//! deep links (`hive5://`), loopback login listener, OS keychain for the session token,
//! notifications, tray with unread badge, single instance, auto-update through the server (`updates.rs`), and the Hive5 Core sidecar
//! (local agent runtime + device runner, see `core.rs`). The webview reaches Rust only through the
//! typed commands in `commands.rs` (PLQ-423).

use tauri::{AppHandle, Manager};

#[cfg(desktop)]
mod auth_listener;
mod commands;
#[cfg(desktop)]
mod core;
mod error;
#[cfg(desktop)]
mod host_metrics;
mod ipc;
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
        .invoke_handler(commands::builder().invoke_handler())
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
