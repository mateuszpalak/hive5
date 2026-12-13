use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_store::StoreExt;

use crate::error::{CommandError, CommandResult};
use crate::ipc::{CompanionLook, CompanionSettings};

pub const COMPANION_WINDOW: &str = "companion";
pub const LOOK_EVENT: &str = "companion-look";
pub const OPEN_GUIDE_EVENT: &str = "companion-open-guide";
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

fn position_window<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>, saved: Option<SavedPosition>) {
    let scale = window.scale_factor().unwrap_or(1.0);
    let side = (settings(app).size.logical_px() * scale).round() as i32;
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
        (false, Some(window)) => window.destroy().map_err(io),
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

pub fn hide<R: Runtime>(app: &AppHandle<R>) -> CommandResult<()> {
    configure(app, CompanionSettings { enabled: false, ..settings(app) }).map(|_| ())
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

pub fn open_guide(app: &AppHandle) -> CommandResult<()> {
    crate::show_main_window(app);
    app.emit_to(crate::MAIN_WINDOW, OPEN_GUIDE_EVENT, ()).map_err(io)
}

#[cfg(test)]
mod tests {
    use super::*;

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
