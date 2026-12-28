#![cfg_attr(mobile, allow(dead_code))]
use tauri::{AppHandle, Manager};

#[cfg(desktop)]
mod auth_listener;
mod commands;
#[cfg(desktop)]
mod companion;
#[cfg(desktop)]
mod confirm;
#[cfg(desktop)]
mod core;
mod error;
#[cfg(desktop)]
mod host_metrics;
mod i18n;
#[cfg(desktop)]
mod install_source;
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
#[cfg(target_os = "linux")]
mod webkit_env;
mod webview_guard;

pub(crate) const MAIN_WINDOW: &str = "main";

pub fn show_main_window(app: &AppHandle) {
    startup::reveal(app, "native");
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        #[cfg(desktop)]
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[allow(clippy::expect_used)]
pub fn run() {
    #[cfg(target_os = "linux")]
    webkit_env::prepare_before_threads_and_gtk();
    startup::mark_process_start();
    #[cfg_attr(mobile, allow(unused_mut))]
    let mut builder = tauri::Builder::default().manage(startup::StartupState::default()).manage(i18n::ShellLocale::default());

    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(|app| tray::app_menu(app, i18n::AppLocale::default().strings()));
    }

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
                show_main_window(app);
            }))
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_dialog::init())
            .manage(core::CoreManager::default())
            .manage(confirm::NativeConfirm::default())
            .manage(local_server::LocalServerManager::default())
            .manage(vps::VpsManager::default())
            .manage(updates::PendingUpdate::default())
            .manage(companion::CompanionState::default());
    }

    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(commands::builder().invoke_handler())
        .setup(|app| {
            let window = webview_guard::build_window(app.handle(), MAIN_WINDOW)?;
            startup::trace("main window built (hidden)");
            startup::stage(&window);
            #[cfg(desktop)]
            {
                #[cfg(any(target_os = "linux", windows))]
                {
                    use tauri_plugin_deep_link::DeepLinkExt;
                    if let Err(err) = app.deep_link().register_all() {
                        log::warn!("deep link registration failed: {err}");
                    }
                }
                tray::create(app.handle())?;
                if let Err(err) = companion::apply(app.handle()) {
                    log::warn!("could not show the Guide companion: {err:?}");
                }
                startup::spawn_safety_net(app.handle());
                tauri::async_runtime::spawn(core::on_app_start(app.handle().clone()));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            {
                match (window.label(), event) {
                    (MAIN_WINDOW, tauri::WindowEvent::CloseRequested { api, .. }) => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    (companion::COMPANION_WINDOW, tauri::WindowEvent::Moved(position)) => companion::remember_position(window.app_handle(), *position),
                    (companion::COMPANION_WINDOW, tauri::WindowEvent::CloseRequested { .. }) => companion::forget_enabled(window.app_handle()),
                    _ => {}
                }
            }
            #[cfg(mobile)]
            let _ = (window, event);
        })
        .build(tauri::generate_context!())
        .expect("error while building Hive5")
        .run(|app, event| {
            #[cfg(desktop)]
            {
                if matches!(event, tauri::RunEvent::Exit) {
                    tauri::async_runtime::block_on(core::on_app_exit(app));
                }
            }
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
        assert!(x >= 18.0 && top >= 10.0, "traffic lights too close to the corner: left {x}, top {top}");
        let gap = pad_left - (x + 2.0 * SPACING + BUTTON);
        assert!((8.0..=20.0).contains(&gap), "gap between the green button and the top bar content is {gap} px");
    }
}
