use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;

use super::cdp::Cdp;
use super::launch::{self, Browser};
use super::network::Gate;
use super::observe::Observer;
use super::page::Page;
use super::request::{CheckRequest, Viewport};
use super::{CheckError, CheckErrorCode, CheckResult, OnScreenshot, ViewResult};
use crate::daemon::Daemon;
use crate::environment::RunningApp;

const START_TIMEOUT: Duration = Duration::from_secs(20);
const VERSION_TIMEOUT: Duration = Duration::from_secs(20);

struct Running {
    cdp: Cdp,
    browser: Browser,
    gate: Gate,
    observer: Arc<Observer>,
    name: String,
}

async fn start(d: &Daemon, app: &RunningApp, program: &Path) -> Result<Running, String> {
    let since = Instant::now();
    let failed = |e: std::io::Error| format!("the browser could not start: {e}");
    let gate = Gate::open(app, &d.cfg.isolation.egress_ports(), "browser").map_err(failed)?;
    let (browser, pipes) = Browser::start(program, &d.paths.browser_profiles(), gate.proxy_address().map_err(failed)?).map_err(failed)?;
    let observer = Arc::new(Observer::new(gate.reach.clone()));
    let watching = observer.clone();
    let cdp = Cdp::connect(pipes.to_browser, pipes.from_browser, move |out, event| watching.on_event(out, &event));
    let name = match tokio::time::timeout(START_TIMEOUT, cdp.call(None, "Browser.getVersion", json!({}))).await {
        Ok(Ok(version)) => version["product"].as_str().unwrap_or("browser").replacen("Headless", "", 1),
        Ok(Err(e)) => {
            browser.close().await;
            return Err(format!("the browser could not start: {e}"));
        }
        Err(_) => {
            browser.close().await;
            return Err("the browser did not start in time".into());
        }
    };
    tracing::debug!(browser = %name, elapsed = ?since.elapsed(), "a browser for a check started");
    Ok(Running { cdp, browser, gate, observer, name: crate::util::truncate_chars(&name, 80) })
}

async fn start_any(d: &Daemon, app: &RunningApp, programs: &[PathBuf]) -> Result<Running, CheckError> {
    let mut why = String::new();
    for program in programs {
        match start(d, app, program).await {
            Ok(running) => return Ok(running),
            Err(e) => {
                tracing::info!(program = %program.display(), error = %e, "a browser for a check did not start");
                why = e;
            }
        }
    }
    Err(CheckError::new(CheckErrorCode::CouldNotStart, why))
}

async fn view(running: Running, viewport: Viewport, request: &CheckRequest, on_screenshot: &OnScreenshot) -> Result<ViewResult, CheckError> {
    let since = Instant::now();
    let opened = Page::open(&running.cdp, viewport, running.observer.clone(), running.gate.reach.clone(), on_screenshot.clone()).await;
    let result = match opened {
        Ok(page) => Ok(page.run(&request.steps).await),
        Err(e) => Err(CheckError::new(CheckErrorCode::CouldNotStart, e)),
    };
    let steps = since.elapsed();
    running.browser.close().await;
    tracing::debug!(?viewport, ?steps, total = ?since.elapsed(), "a view of a browser check ended");
    result
}

async fn version_of(cwd: &Path) -> (Option<String>, Option<bool>) {
    let read = async {
        let repo = crate::review_git::Repo::open(cwd).await?;
        let (head, tree) = repo.snapshot().await?;
        let committed = repo.git(&["rev-parse", "--verify", "HEAD^{tree}"]).await?;
        Ok::<_, String>((head, tree != committed))
    };
    match tokio::time::timeout(VERSION_TIMEOUT, read).await {
        Ok(Ok((head, uncommitted))) => (Some(head), Some(uncommitted)),
        _ => (None, None),
    }
}

pub async fn run(d: &Arc<Daemon>, app: &RunningApp, request: &CheckRequest, on_screenshot: &OnScreenshot) -> Result<CheckResult, CheckError> {
    let programs = launch::installed(d).map_err(|e| CheckError::new(CheckErrorCode::NoBrowser, e))?;
    let (commit, uncommitted) = version_of(&app.cwd).await;
    let mut views = Vec::new();
    let mut browser = String::new();
    for viewport in &request.viewports {
        let running = start_any(d, app, &programs).await?;
        browser.clone_from(&running.name);
        views.push(view(running, *viewport, request, on_screenshot).await?);
    }
    Ok(CheckResult { browser, commit, uncommitted, views })
}
