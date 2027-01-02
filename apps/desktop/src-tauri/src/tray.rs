use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::i18n::{ShellLocale, Strings};

const TRAY_ID: &str = "main";
const SETTINGS_ITEM_ID: &str = "settings";
const OPEN_SETTINGS_EVENT: &str = "menu://settings";

fn shell_strings(app: &AppHandle) -> &'static Strings {
    app.state::<ShellLocale>().strings()
}

fn tray_menu(app: &AppHandle, s: &Strings) -> tauri::Result<Menu<tauri::Wry>> {
    let show = MenuItem::with_id(app, "show", s.tray_show, true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", s.tray_quit, true, None::<&str>)?;
    Menu::with_items(app, &[&show, &separator, &quit])
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let s = shell_strings(app);
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(s.tooltip(0))
        .menu(&tray_menu(app, s)?)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => crate::show_main_window(app),
            "quit" => app.exit(0),
            SETTINGS_ITEM_ID => {
                crate::show_main_window(app);
                let _ = app.emit(OPEN_SETTINGS_EVENT, ());
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                crate::show_main_window(tray.app_handle());
            }
        });
    #[cfg(target_os = "macos")]
    {
        tray = tray.icon(tauri::include_image!("icons/tray/macos-template.png")).icon_as_template(true);
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

pub fn set_unread(app: &AppHandle, count: u32) {
    app.state::<ShellLocale>().set_unread(count);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(shell_strings(app).tooltip(count)));
        #[cfg(target_os = "macos")]
        {
            let _ = tray.set_title(if count > 0 { Some(count.to_string()) } else { None });
        }
    }
}

pub fn apply_locale(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<ShellLocale>();
    let s = state.strings();
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(tray_menu(app, s)?))?;
        tray.set_tooltip(Some(s.tooltip(state.unread())))?;
    }
    #[cfg(target_os = "macos")]
    app.set_menu(app_menu(app, s)?)?;
    Ok(())
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn app_menu(app: &AppHandle, s: &Strings) -> tauri::Result<Menu<tauri::Wry>> {
    let pkg = app.package_info();
    let config = app.config();
    let about = tauri::menu::AboutMetadata {
        name: Some(pkg.name.clone()),
        version: Some(pkg.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config.bundle.publisher.clone().map(|p| vec![p]),
        ..Default::default()
    };
    let sep = || PredefinedMenuItem::separator(app);
    let app_submenu = Submenu::with_items(
        app,
        pkg.name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(app, Some(s.menu_about), Some(about))?,
            &sep()?,
            &MenuItem::with_id(app, SETTINGS_ITEM_ID, s.menu_settings, true, Some("Cmd+,"))?,
            &sep()?,
            &PredefinedMenuItem::services(app, Some(s.menu_services))?,
            &sep()?,
            &PredefinedMenuItem::hide(app, Some(s.menu_hide))?,
            &PredefinedMenuItem::hide_others(app, Some(s.menu_hide_others))?,
            &PredefinedMenuItem::show_all(app, Some(s.menu_show_all))?,
            &sep()?,
            &PredefinedMenuItem::quit(app, Some(s.menu_quit))?,
        ],
    )?;
    let file = Submenu::with_items(app, s.menu_file, true, &[&PredefinedMenuItem::close_window(app, Some(s.menu_close_window))?])?;
    let edit = Submenu::with_items(
        app,
        s.menu_edit,
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(s.menu_undo))?,
            &PredefinedMenuItem::redo(app, Some(s.menu_redo))?,
            &sep()?,
            &PredefinedMenuItem::cut(app, Some(s.menu_cut))?,
            &PredefinedMenuItem::copy(app, Some(s.menu_copy))?,
            &PredefinedMenuItem::paste(app, Some(s.menu_paste))?,
            &PredefinedMenuItem::select_all(app, Some(s.menu_select_all))?,
        ],
    )?;
    let view = Submenu::with_items(app, s.menu_view, true, &[&PredefinedMenuItem::fullscreen(app, Some(s.menu_fullscreen))?])?;
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        s.menu_window,
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(s.menu_minimize))?,
            &PredefinedMenuItem::maximize(app, Some(s.menu_zoom))?,
            &sep()?,
            &PredefinedMenuItem::close_window(app, Some(s.menu_close_window))?,
        ],
    )?;
    let help = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, s.menu_help, true, &[])?;
    Menu::with_items(app, &[&app_submenu, &file, &edit, &view, &window, &help])
}
