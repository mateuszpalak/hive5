#[cfg(unix)]
mod cdp;
#[cfg(unix)]
mod launch;
#[cfg(unix)]
mod network;
#[cfg(unix)]
mod observe;
#[cfg(unix)]
mod page;
#[cfg(unix)]
mod recording;
pub mod request;
#[cfg(unix)]
mod session;
#[cfg(unix)]
mod webm;

use std::collections::HashSet;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::Serialize;
use tokio::sync::Semaphore;

use crate::daemon::Daemon;
use crate::environment::RunningApp;
use request::{CheckRequest, Viewport};

pub const MAX_CHECKS_AT_ONCE: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckErrorCode {
    Invalid,
    NotReady,
    NotEnabled,
    NoBrowser,
    CouldNotStart,
    Unsupported,
    Busy,
    Ended,
    TimedOut,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CheckError {
    pub code: CheckErrorCode,
    pub message: String,
}

impl CheckError {
    pub fn new(code: CheckErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: crate::util::truncate_chars(&message.into(), 500) }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FailedRequest {
    pub method: String,
    pub url: String,
    pub status: Option<u16>,
    pub error: Option<String>,
    pub blocked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StepError {
    pub step: usize,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewResult {
    pub viewport: Viewport,
    pub address: String,
    pub title: String,
    pub text: String,
    pub controls: Vec<String>,
    pub console_errors: Vec<String>,
    pub failed_requests: Vec<FailedRequest>,
    pub step_error: Option<StepError>,
    pub recording: Option<RecordingInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingInfo {
    pub width: u32,
    pub height: u32,
    pub duration_ms: u32,
    pub bytes: usize,
    pub cut: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    pub browser: String,
    pub commit: Option<String>,
    pub uncommitted: Option<bool>,
    pub views: Vec<ViewResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Screenshot {
    pub viewport: Viewport,
    pub name: String,
    pub address: String,
    pub width: u32,
    pub height: u32,
    pub mime_type: &'static str,
    pub data_base64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingPart {
    pub viewport: Viewport,
    pub data_base64: String,
}

pub enum Media {
    Screenshot(Screenshot),
    RecordingPart(RecordingPart),
}

pub type OnMedia = Arc<dyn Fn(Media) + Send + Sync>;

#[derive(Debug)]
pub struct BrowserHub {
    runs: Mutex<HashSet<String>>,
    slots: Semaphore,
}

impl Default for BrowserHub {
    fn default() -> Self {
        Self { runs: Mutex::default(), slots: Semaphore::new(MAX_CHECKS_AT_ONCE) }
    }
}

struct RunHold<'a> {
    hub: &'a BrowserHub,
    run_id: String,
}

impl Drop for RunHold<'_> {
    fn drop(&mut self) {
        self.hub.lock().remove(&self.run_id);
    }
}

impl BrowserHub {
    fn lock(&self) -> MutexGuard<'_, HashSet<String>> {
        self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn hold(&self, run_id: &str) -> Option<RunHold<'_>> {
        self.lock().insert(run_id.to_string()).then(|| RunHold { hub: self, run_id: run_id.to_string() })
    }
}

fn app_of(d: &Daemon, run_id: &str) -> Result<(RunningApp, tokio::sync::watch::Receiver<Option<RunningApp>>), CheckError> {
    let not_ready = || CheckError::new(CheckErrorCode::NotReady, "The project environment of this run is not ready");
    let watched = d.environments.app_of(run_id).ok_or_else(not_ready)?;
    let app = watched.borrow().clone().ok_or_else(not_ready)?;
    if !app.browser {
        return Err(CheckError::new(CheckErrorCode::NotEnabled, "The project environment does not allow opening the application in a browser"));
    }
    Ok((app, watched))
}

pub async fn check(d: &Arc<Daemon>, run_id: &str, request: CheckRequest, on_media: OnMedia) -> Result<CheckResult, CheckError> {
    request.validate().map_err(|e| CheckError::new(CheckErrorCode::Invalid, e))?;
    let (app, mut watched) = app_of(d, run_id)?;
    let busy = || CheckError::new(CheckErrorCode::Busy, "Another browser check is running; try again when it is done");
    let _run = d.browsers.hold(run_id).ok_or_else(busy)?;
    let _slot = d.browsers.slots.try_acquire().map_err(|_| busy())?;
    tokio::select! {
        biased;
        _ = watched.wait_for(Option::is_none) => Err(CheckError::new(CheckErrorCode::Ended, "The project environment stopped during the check")),
        done = tokio::time::timeout(request::TOTAL_TIMEOUT, drive(d, &app, &request, &on_media)) => {
            done.unwrap_or_else(|_| Err(CheckError::new(CheckErrorCode::TimedOut, "The browser check took too long")))
        }
    }
}

#[cfg(unix)]
async fn drive(d: &Arc<Daemon>, app: &RunningApp, request: &CheckRequest, on_media: &OnMedia) -> Result<CheckResult, CheckError> {
    session::run(d, app, request, on_media).await
}

#[cfg(not(unix))]
#[allow(clippy::unused_async)]
async fn drive(_d: &Arc<Daemon>, _app: &RunningApp, _request: &CheckRequest, _on_media: &OnMedia) -> Result<CheckResult, CheckError> {
    Err(CheckError::new(CheckErrorCode::Unsupported, "Browser checks are not available on this operating system yet"))
}

pub fn remove_leftover_profiles(paths: &crate::paths::Paths) {
    #[cfg(unix)]
    launch::remove_leftovers(&paths.browser_profiles());
    #[cfg(not(unix))]
    let _ = paths;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_has_one_check_at_a_time() {
        let hub = BrowserHub::default();
        let first = hub.hold("r1").unwrap();
        assert!(hub.hold("r1").is_none());
        assert!(hub.hold("r2").is_some());
        drop(first);
        assert!(hub.hold("r1").is_some());
    }
}
