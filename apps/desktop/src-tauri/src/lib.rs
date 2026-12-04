//! Hive5 desktop shell. The UI is the `apps/web` build; this crate only adds native glue:
//! deep links (`hive5://`), loopback login listener, OS keychain for the session token,
//! notifications, tray with unread badge, native strings in the app language (`i18n.rs`), single instance, auto-update through the server (`updates.rs`), a Hive5 server on this computer through Docker (`local_server.rs`), runner installs on a VPS over SSH, a server's setup token read over SSH, the Hive5 server installed over SSH and the local Tailscale status (`vps.rs`, `setup_token_ssh.rs`, `server_ssh.rs`, `tailscale.rs`), and the Hive5 Core sidecar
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
mod i18n;
mod ipc;
#[cfg(desktop)]
mod local_server;
#[cfg(desktop)]
mod secure;
#[cfg(desktop)]
mod server_ssh;
#[cfg(desktop)]
mod setup_token_ssh;
mod startup;
#[cfg(desktop)]
mod tailscale;
#[cfg(desktop)]
mod tray;
#[cfg(desktop)]
mod updates;
#[cfg(desktop)]
mod vps;
mod webview_guard;

const MAIN_WINDOW: &str = "main";

/// Bring the main window to the front (deep link, tray click, dock click, second instance). During
/// startup this is also the reveal (`startup.rs`): the user asked for the window, so it is shown even
/// if the splash has not painted yet.
pub fn show_main_window(app: &AppHandle) {
    startup::reveal(app, "native");
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[allow(clippy::expect_used)] // without a built app there is no window and no runtime: aborting is the only option
pub fn run() {
    startup::mark_process_start();
    let mut builder = tauri::Builder::default().manage(startup::StartupState::default()).manage(i18n::ShellLocale::default());

    // macOS: Tauri's default app menu, but with labels from the shell's string table (English until
    // the web app reports its language, then rebuilt by `tray::apply_locale`)
    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(|app| tray::app_menu(app, i18n::AppLocale::default().strings()));
    }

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
            .manage(local_server::LocalServerManager::default())
            .manage(vps::VpsManager::default())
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
            // navigation and new-window guards (webview_guard.rs). It starts hidden and is staged
            // (macOS: on screen at alpha 0, so WebKit renders the splash) until the web UI reports
            // that the splash has painted (startup.rs, PLQ-469).
            let window = webview_guard::build_window(app.handle(), MAIN_WINDOW)?;
            startup::trace("main window built (hidden)");
            startup::stage(&window);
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
                // in case the page never reports (broken bundle, stuck webview); a window that was
                // revealed and then sent to the tray is left alone
                startup::spawn_safety_net(app.handle());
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
    /// The macOS traffic lights (`trafficLightPosition` in tauri.macos.conf.json) and the web top
    /// bar (`--titlebar-height` / `--titlebar-pad-left` in apps/web/src/styles.css) are laid out
    /// together (PLQ-450). AppKit geometry, measured on macOS 26+: the buttons are 14 pt wide and
    /// 23 pt apart, and tao/wry keep each button 9 pt above the bottom of a title bar `14 + y`
    /// tall, so `y` is not the top margin: the buttons' top is `y - 9` and their centre `y - 2`.
    #[test]
    fn traffic_lights_line_up_with_the_web_title_bar() {
        const BUTTON: f64 = 14.0;
        const SPACING: f64 = 23.0;
        const BOTTOM_MARGIN: f64 = 9.0;

        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        let pos = &conf["app"]["windows"][0]["trafficLightPosition"];
        let (x, y) = (pos["x"].as_f64().unwrap(), pos["y"].as_f64().unwrap());

        let css = include_str!("../../../web/src/styles.css");
        let px = |var: &str| -> f64 {
            let start = css.find(&format!("{var}:")).unwrap_or_else(|| panic!("{var} missing in styles.css")) + var.len() + 1;
            let value = css[start..].split(';').next().unwrap().trim();
            value.strip_suffix("px").unwrap_or_else(|| panic!("{var} is not in px: {value}")).parse().unwrap()
        };
        let bar_height = px("--titlebar-height");
        let pad_left = px("--titlebar-pad-left");

        let top = y - BOTTOM_MARGIN;
        let centre_y = top + BUTTON / 2.0;
        assert!((centre_y - bar_height / 2.0).abs() <= 0.5, "traffic lights centred at {centre_y}, top bar centre {}", bar_height / 2.0);
        // clear of the rounded window corner
        assert!(x >= 18.0 && top >= 10.0, "traffic lights too close to the corner: left {x}, top {top}");
        let gap = pad_left - (x + 2.0 * SPACING + BUTTON);
        assert!((8.0..=20.0).contains(&gap), "gap between the green button and the top bar content is {gap} px");
    }
}
