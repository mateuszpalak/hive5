use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_store::StoreExt;

use crate::error::{CommandError, CommandResult};
use crate::ipc::{CompanionLook, CompanionSettings};

pub const COMPANION_WINDOW: &str = "companion";
pub const LOOK_EVENT: &str = "companion-look";
pub const GUIDE_CHAT_WINDOW: &str = "guide-chat";
pub const OPEN_IN_APP_EVENT: &str = "guide-open-in-app";
const APP_PATH_MAX: usize = 2048;
const GUIDE_CHAT_PATH: &str = "guide-chat";
const GUIDE_CHAT_SIZE: (f64, f64) = (400.0, 600.0);
const GUIDE_CHAT_MIN: (f64, f64) = (320.0, 420.0);
const GUIDE_CHAT_GAP: i32 = 12;
const PAGE: &str = "companion.html";
const STORE_FILE: &str = "companion.json";
const SETTINGS_KEY: &str = "settings";
const POSITION_KEY: &str = "position";
const EDGE_MARGIN: i32 = 32;
const MAX_NAME: usize = 80;
const MAX_AVATAR: usize = 64;

#[derive(Default)]
pub struct CompanionState(Mutex<CompanionLook>);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedPosition {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Area {
    fn holds(&self, x: i32, y: i32, side: i32) -> bool {
        x >= self.x && y >= self.y && x + side <= self.x + self.width && y + side <= self.y + self.height
    }
}

pub fn beside(pet: Area, size: (i32, i32), areas: &[Area]) -> Option<SavedPosition> {
    let area = areas.iter().find(|a| a.holds(pet.x, pet.y, 1)).or_else(|| areas.first())?;
    let (width, height) = size;
    let left = pet.x - GUIDE_CHAT_GAP - width;
    let x = if left >= area.x { left } else { pet.x + pet.width + GUIDE_CHAT_GAP };
    let x = x.clamp(area.x, (area.x + area.width - width).max(area.x));
    let y = (pet.y + pet.height - height).clamp(area.y, (area.y + area.height - height).max(area.y));
    Some(SavedPosition { x, y })
}

pub fn place(saved: Option<SavedPosition>, areas: &[Area], side: i32) -> Option<SavedPosition> {
    if let Some(p) = saved.filter(|p| areas.iter().any(|a| a.holds(p.x, p.y, side))) {
        return Some(p);
    }
    let a = areas.first()?;
    let margin = EDGE_MARGIN.min(a.width / 4).min(a.height / 4);
    Some(SavedPosition { x: a.x + (a.width - side - margin).max(0), y: a.y + (a.height - side - margin).max(0) })
}

pub fn clean_look(look: CompanionLook) -> CompanionLook {
    let name: String = look.name.trim().chars().take(MAX_NAME).collect();
    let avatar =
        look.avatar.map(|a| a.trim().to_string()).filter(|a| !a.is_empty() && a.chars().count() <= MAX_AVATAR && !a.contains(':') && !a.starts_with('/'));
    CompanionLook { name, avatar, attention: look.attention }
}

fn io(err: impl std::fmt::Display) -> CommandError {
    CommandError::io(err.to_string())
}

fn read<R: Runtime, T: for<'de> Deserialize<'de>>(app: &AppHandle<R>, key: &str) -> Option<T> {
    serde_json::from_value(app.store(STORE_FILE).ok()?.get(key)?).ok()
}

pub fn settings<R: Runtime>(app: &AppHandle<R>) -> CompanionSettings {
    read(app, SETTINGS_KEY).unwrap_or_default()
}

fn areas<R: Runtime>(app: &AppHandle<R>) -> Vec<Area> {
    let primary = app.primary_monitor().ok().flatten();
    let others = app.available_monitors().unwrap_or_default();
    primary
        .into_iter()
        .chain(others)
        .map(|m| {
            let r = m.work_area();
            Area {
                x: r.position.x,
                y: r.position.y,
                width: i32::try_from(r.size.width).unwrap_or(i32::MAX),
                height: i32::try_from(r.size.height).unwrap_or(i32::MAX),
            }
        })
        .collect()
}

#[expect(clippy::cast_possible_truncation, reason = "the value is rounded and clamped to the i32 range first")]
fn physical_px(logical: f64) -> i32 {
    logical.round().clamp(f64::from(i32::MIN), f64::from(i32::MAX)) as i32
}

fn position_window<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>, saved: Option<SavedPosition>) {
    let scale = window.scale_factor().unwrap_or(1.0);
    let side = physical_px(settings(app).size.logical_px() * scale);
    if let Some(p) = place(saved, &areas(app), side) {
        let _ = window.set_position(PhysicalPosition::new(p.x, p.y));
    }
}

fn open<R: Runtime>(app: &AppHandle<R>, s: CompanionSettings) -> tauri::Result<()> {
    let nav_dev = crate::webview_guard::dev_url(app);
    let px = s.size.logical_px();
    let window = WebviewWindowBuilder::new(app, COMPANION_WINDOW, WebviewUrl::App(PAGE.into()))
        .title("Hive5 Guide")
        .inner_size(px, px)
        .min_inner_size(px, px)
        .max_inner_size(px, px)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .focused(false)
        .visible(false)
        .on_navigation(move |url| crate::webview_guard::is_app_url(url, nav_dev.as_ref()))
        .build()?;
    position_window(app, &window, read(app, POSITION_KEY));
    window.show()
}

pub fn apply<R: Runtime>(app: &AppHandle<R>) -> CommandResult<()> {
    let s = settings(app);
    match (s.enabled, app.get_webview_window(COMPANION_WINDOW)) {
        (true, Some(window)) => {
            let side = tauri::LogicalSize::new(s.size.logical_px(), s.size.logical_px());
            window.set_min_size(Some(side)).map_err(io)?;
            window.set_max_size(Some(side)).map_err(io)?;
            window.set_size(side).map_err(io)?;
            position_window(app, &window, read(app, POSITION_KEY));
            Ok(())
        }
        (true, None) => open(app, s).map_err(io),
        (false, Some(window)) => {
            if let Some(chat) = app.get_webview_window(GUIDE_CHAT_WINDOW) {
                chat.destroy().map_err(io)?;
            }
            window.destroy().map_err(io)
        }
        (false, None) => Ok(()),
    }
}

fn save_settings<R: Runtime>(app: &AppHandle<R>, s: CompanionSettings) -> CommandResult<()> {
    let store = app.store(STORE_FILE).map_err(io)?;
    store.set(SETTINGS_KEY, serde_json::to_value(s).map_err(io)?);
    store.save().map_err(io)
}

pub fn configure<R: Runtime>(app: &AppHandle<R>, s: CompanionSettings) -> CommandResult<CompanionSettings> {
    save_settings(app, s)?;
    apply(app)?;
    Ok(s)
}

pub fn forget_enabled<R: Runtime>(app: &AppHandle<R>) {
    if let Err(err) = save_settings(app, CompanionSettings { enabled: false, ..settings(app) }) {
        log::warn!("could not save the companion setting: {err:?}");
    }
}

pub fn reset_position<R: Runtime>(app: &AppHandle<R>) -> CommandResult<()> {
    let store = app.store(STORE_FILE).map_err(io)?;
    store.delete(POSITION_KEY);
    store.save().map_err(io)?;
    if let Some(window) = app.get_webview_window(COMPANION_WINDOW) {
        position_window(app, &window, None);
    }
    Ok(())
}

pub fn remember_position<R: Runtime>(app: &AppHandle<R>, position: PhysicalPosition<i32>) {
    if let Ok(store) = app.store(STORE_FILE) {
        let saved = SavedPosition { x: position.x, y: position.y };
        if let Ok(value) = serde_json::to_value(saved) {
            store.set(POSITION_KEY, value);
        }
    }
}

pub fn look<R: Runtime>(app: &AppHandle<R>) -> CompanionLook {
    app.state::<CompanionState>().0.lock().map(|l| l.clone()).unwrap_or_default()
}

pub fn set_look<R: Runtime>(app: &AppHandle<R>, next: CompanionLook) -> CommandResult<()> {
    let next = clean_look(next);
    {
        let state = app.state::<CompanionState>();
        let mut current = state.0.lock().map_err(io)?;
        if *current == next {
            return Ok(());
        }
        current.clone_from(&next);
    }
    if app.get_webview_window(COMPANION_WINDOW).is_some() {
        app.emit_to(COMPANION_WINDOW, LOOK_EVENT, next).map_err(io)?;
    }
    Ok(())
}

fn window_area<R: Runtime>(window: &tauri::WebviewWindow<R>) -> Option<Area> {
    let at = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(Area { x: at.x, y: at.y, width: i32::try_from(size.width).ok()?, height: i32::try_from(size.height).ok()? })
}

pub fn toggle_guide_chat(app: &AppHandle) -> CommandResult<()> {
    if let Some(chat) = app.get_webview_window(GUIDE_CHAT_WINDOW) {
        return chat.destroy().map_err(io);
    }
    let name = look(app).name;
    let title = if name.is_empty() { "Hive5".to_owned() } else { name };
    let builder = WebviewWindowBuilder::new(app, GUIDE_CHAT_WINDOW, WebviewUrl::App(GUIDE_CHAT_PATH.into()))
        .title(title)
        .inner_size(GUIDE_CHAT_SIZE.0, GUIDE_CHAT_SIZE.1)
        .min_inner_size(GUIDE_CHAT_MIN.0, GUIDE_CHAT_MIN.1)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .resizable(true)
        .always_on_top(true)
        .visible(false);
    let chat = crate::webview_guard::guarded(app, builder).build().map_err(io)?;
    chat.show().map_err(io)?;
    let pet = app.get_webview_window(COMPANION_WINDOW).as_ref().and_then(window_area);
    let scale = chat.scale_factor().unwrap_or(1.0);
    let wanted = (physical_px(GUIDE_CHAT_SIZE.0 * scale), physical_px(GUIDE_CHAT_SIZE.1 * scale));
    let size = Some(window_area(&chat).map_or(wanted, |a| (a.width.max(wanted.0), a.height.max(wanted.1))));
    if let Some(p) = pet.zip(size).and_then(|(pet, size)| beside(pet, size, &areas(app))) {
        let _ = chat.set_position(PhysicalPosition::new(p.x, p.y));
    }
    chat.set_focus().map_err(io)
}

pub fn close_guide_chat(app: &AppHandle) -> CommandResult<()> {
    match app.get_webview_window(GUIDE_CHAT_WINDOW) {
        Some(chat) => chat.destroy().map_err(io),
        None => Ok(()),
    }
}

pub fn app_path(path: &str) -> Option<&str> {
    let inside = path.starts_with('/') && !path.starts_with("//") && !path.contains('\\');
    (inside && path.len() <= APP_PATH_MAX && !path.chars().any(char::is_control)).then_some(path)
}

pub fn open_in_app(app: &AppHandle, path: &str) -> CommandResult<()> {
    let path = app_path(path).ok_or_else(|| CommandError::invalid("not an app path"))?;
    crate::show_main_window(app);
    app.emit_to(crate::MAIN_WINDOW, OPEN_IN_APP_EVENT, path).map_err(io)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_path_inside_the_app_opens_in_the_main_window() {
        assert_eq!(app_path("/chat/c1?c=x"), Some("/chat/c1?c=x"));
        for bad in ["https://evil.test", "//evil.test", "chat/c1", "/a\\b", "/a\nb", ""] {
            assert_eq!(app_path(bad), None, "{bad}");
        }
        assert_eq!(app_path(&format!("/{}", "a".repeat(APP_PATH_MAX))), None);
    }

    const SCREEN: Area = Area { x: 0, y: 0, width: 1920, height: 1040 };
    const SECOND: Area = Area { x: 1920, y: 0, width: 1280, height: 1024 };

    #[test]
    fn a_saved_position_on_a_screen_is_kept() {
        let saved = SavedPosition { x: 2000, y: 300 };
        assert_eq!(place(Some(saved), &[SCREEN, SECOND], 88), Some(saved));
    }

    #[test]
    fn a_position_off_every_screen_falls_back_to_the_bottom_right_corner() {
        let gone = SavedPosition { x: 4000, y: 300 };
        assert_eq!(place(Some(gone), &[SCREEN], 88), Some(SavedPosition { x: 1920 - 88 - 32, y: 1040 - 88 - 32 }));
        assert_eq!(place(None, &[SECOND], 88), Some(SavedPosition { x: 1920 + 1280 - 88 - 32, y: 1024 - 88 - 32 }));
        let half_out = SavedPosition { x: 1900, y: 300 };
        assert_eq!(place(Some(half_out), &[SCREEN], 88), Some(SavedPosition { x: 1800, y: 920 }));
    }

    #[test]
    fn the_chat_opens_beside_the_pet_and_stays_on_its_screen() {
        let pet = Area { x: 1800, y: 900, width: 88, height: 88 };
        assert_eq!(beside(pet, (400, 600), &[SCREEN]), Some(SavedPosition { x: 1800 - 12 - 400, y: 900 + 88 - 600 }));
        let left_edge = Area { x: 10, y: 20, width: 88, height: 88 };
        assert_eq!(beside(left_edge, (400, 600), &[SCREEN]), Some(SavedPosition { x: 10 + 88 + 12, y: 0 }));
        let on_second = Area { x: 1950, y: 500, width: 88, height: 88 };
        assert_eq!(beside(on_second, (400, 600), &[SCREEN, SECOND]), Some(SavedPosition { x: 1950 + 88 + 12, y: 0 }));
        assert_eq!(beside(pet, (400, 600), &[]), None);
    }

    #[test]
    fn no_screen_means_no_position() {
        assert_eq!(place(None, &[], 88), None);
    }

    #[test]
    fn the_look_keeps_only_a_short_name_and_an_emoji_or_word_avatar() {
        let look = |avatar: &str| clean_look(CompanionLook { name: format!("  {}  ", "G".repeat(200)), avatar: Some(avatar.into()), attention: true });
        let kept = look("🧭");
        assert_eq!(kept.name.len(), MAX_NAME);
        assert_eq!(kept.avatar.as_deref(), Some("🧭"));
        assert!(kept.attention);
        for dropped in ["https://evil.example/a.png", "data:image/png;base64,AAAA", "/mascots/x.webp", "   ", &"x".repeat(MAX_AVATAR + 1)] {
            assert_eq!(look(dropped).avatar, None, "{dropped}");
        }
    }
}
