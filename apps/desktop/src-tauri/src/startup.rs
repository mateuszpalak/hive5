//! Startup order of the main window (PLQ-469): the first frame anyone sees is the painted splash.
//!
//! WKWebView does not render a page whose window is not on screen: `document.visibilityState` is
//! `hidden`, `requestAnimationFrame` never fires and nothing is committed until the window is
//! ordered in. Showing a hidden window therefore always shows it *before* its first frame, and for
//! the frames until WebKit commits one the window is see-through: with the transparent window and
//! the sidebar vibrancy of `tauri.macos.conf.json` that is an empty, frosted Hive5 window with
//! traffic lights, and only then the meadow of the splash.
//!
//! So the window goes through three states:
//!
//! 1. **hidden**: built from its `tauri.conf.json` entry with `visible: false`
//!    ([`crate::webview_guard::build_window`] enforces it);
//! 2. **staged** (macOS): ordered in at alpha 0 and click-through, right after it is built. WebKit
//!    treats it as visible, so the page loads, paints the splash and runs its animation frames, but
//!    nothing reaches the screen;
//! 3. **revealed**: alpha 1 and focused, when the web side reports (command `app_window_reveal`)
//!    that a frame with the splash has been painted (`public/splash/splash.js`), or that the app
//!    painted when there is no splash (`src/main.tsx`). A deep link, the tray, the dock or a second
//!    instance reveal it too, and a safety net does after [`SAFETY_NET`] in case the page never gets
//!    that far.
//!
//! Windows / Linux keep the window hidden until the reveal and then show it (no staging).
//!
//! Every step is traced with the time since the process started (`log` + stderr in debug builds),
//! so the order can be read from a debug run.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Deserialize;
use specta::Type;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

/// The page did not report in time: show the window anyway.
pub const SAFETY_NET: Duration = Duration::from_secs(4);

static PROCESS_START: OnceLock<Instant> = OnceLock::new();

/// Call first thing in `run()`, so traces count from the process start.
pub fn mark_process_start() {
    PROCESS_START.get_or_init(Instant::now);
}

/// One startup step, with milliseconds since the process started.
pub fn trace(step: &str) {
    let ms = PROCESS_START.get_or_init(Instant::now).elapsed().as_millis();
    log::info!("startup +{ms}ms: {step}");
    #[cfg(debug_assertions)]
    eprintln!("[hive5 startup +{ms}ms] {step}");
}

/// Who asks for the reveal (logged).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum RevealSource {
    /// the startup splash painted its first frame
    Splash,
    /// the app painted (no splash on this load)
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

/// Whether the main window has been revealed once (managed state).
#[derive(Debug, Default)]
pub struct StartupState {
    revealed: AtomicBool,
}

impl StartupState {
    /// `true` exactly once: for the first caller, who then reveals the window.
    pub fn claim_reveal(&self) -> bool {
        !self.revealed.swap(true, Ordering::SeqCst)
    }

    pub fn is_revealed(&self) -> bool {
        self.revealed.load(Ordering::SeqCst)
    }
}

/// Right after the window is built: order it in invisibly so WebKit renders the page (macOS).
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

/// Reveal the main window if nobody has yet. Returns whether this call revealed it.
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

/// Safety net: reveal after [`SAFETY_NET`] unless the page (or the user) already did.
pub fn spawn_safety_net<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SAFETY_NET);
        if handle.try_state::<StartupState>().is_some_and(|s| !s.is_revealed()) {
            reveal(&handle, "safety net");
        }
    });
}

/// Alpha 0 + click-through while staged, alpha 1 + normal clicks once revealed.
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
    // look the NSWindow up among the app's windows instead of dereferencing the raw pointer
    // (this crate forbids unsafe code)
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
