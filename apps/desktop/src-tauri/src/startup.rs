use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Deserialize;
use specta::Type;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

pub const SAFETY_NET: Duration = Duration::from_secs(4);

static PROCESS_START: OnceLock<Instant> = OnceLock::new();

pub fn mark_process_start() {
    PROCESS_START.get_or_init(Instant::now);
}

pub fn trace(step: &str) {
    let ms = PROCESS_START.get_or_init(Instant::now).elapsed().as_millis();
    log::info!("startup +{ms}ms: {step}");
    #[cfg(debug_assertions)]
    eprintln!("[hive5 startup +{ms}ms] {step}");
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum RevealSource {
    Splash,
    App,
}

impl RevealSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Splash => "splash",
            Self::App => "app",
        }
    }
}

#[derive(Debug, Default)]
pub struct StartupState {
    revealed: AtomicBool,
}

impl StartupState {
    pub fn claim_reveal(&self) -> bool {
        !self.revealed.swap(true, Ordering::SeqCst)
    }

    pub fn is_revealed(&self) -> bool {
        self.revealed.load(Ordering::SeqCst)
    }
}

pub fn stage<R: Runtime>(window: &WebviewWindow<R>) {
    #[cfg(target_os = "macos")]
    {
        set_see_through(window, true);
        if let Err(err) = window.show() {
            log::warn!("staging the main window failed: {err}");
            set_see_through(window, false);
            return;
        }
        trace("window staged (on screen at alpha 0)");
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

pub fn reveal<R: Runtime>(app: &AppHandle<R>, by: &str) -> bool {
    let Some(state) = app.try_state::<StartupState>() else { return false };
    if !state.claim_reveal() {
        trace(&format!("reveal requested by {by}: already revealed"));
        return false;
    }
    trace(&format!("reveal requested by {by}"));
    let handle = app.clone();
    let result = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window(crate::MAIN_WINDOW) else { return };
        #[cfg(target_os = "macos")]
        set_see_through(&window, false);
        let _ = window.show();
        let _ = window.set_focus();
        trace("window revealed");
    });
    if let Err(err) = result {
        log::warn!("revealing the main window failed: {err}");
    }
    true
}

pub fn spawn_safety_net<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SAFETY_NET);
        if handle.try_state::<StartupState>().is_some_and(|s| !s.is_revealed()) {
            reveal(&handle, "safety net");
        }
    });
}

#[cfg(target_os = "macos")]
fn set_see_through<R: Runtime>(window: &WebviewWindow<R>, see_through: bool) {
    use objc2::rc::Retained;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;

    let Some(mtm) = MainThreadMarker::new() else {
        log::warn!("window alpha can only change on the main thread");
        return;
    };
    let Ok(target) = window.ns_window() else { return };
    let windows = NSApplication::sharedApplication(mtm).windows().to_vec();
    let Some(ns_window) = windows.iter().find(|w| Retained::as_ptr(w).cast::<std::ffi::c_void>() == target.cast_const()) else {
        log::warn!("main NSWindow not found");
        return;
    };
    ns_window.setAlphaValue(if see_through { 0.0 } else { 1.0 });
    ns_window.setIgnoresMouseEvents(see_through);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_is_revealed_once() {
        let state = StartupState::default();
        assert!(!state.is_revealed());
        assert!(state.claim_reveal(), "the first caller reveals");
        assert!(state.is_revealed());
        assert!(!state.claim_reveal(), "later callers (app after splash, safety net, tray) do not reveal again");
    }

    #[test]
    fn reveal_sources_are_lowercase_on_the_wire() {
        assert_eq!(serde_json::from_str::<RevealSource>("\"splash\"").unwrap(), RevealSource::Splash);
        assert_eq!(serde_json::from_str::<RevealSource>("\"app\"").unwrap(), RevealSource::App);
        assert!(serde_json::from_str::<RevealSource>("\"native\"").is_err());
    }
}
