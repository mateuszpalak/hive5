use std::convert::Infallible;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{json, Value};
use tokio::sync::Mutex;

use super::cdp::Cdp;
use super::network::Reach;
use super::observe::{shown_address, Observer};
use super::recording::{Recording, FRAME_EVERY, FRAME_QUALITY, PAUSE_BETWEEN_STEPS};
use super::request::{Key, Step, Viewport};
use super::{Media, OnMedia, RecordingInfo, RecordingPart, Screenshot, StepError, ViewResult};

const SCRIPT: &str = include_str!("page.js");
const SCRIPT_TIMEOUT_MS: u64 = 5000;
const LOAD_TIMEOUT: Duration = Duration::from_secs(20);
const REQUESTS_TIMEOUT: Duration = Duration::from_secs(4);
const QUIET: Duration = Duration::from_millis(400);
const POLL: Duration = Duration::from_millis(50);
const DEFAULT_TEXT_WAIT_MS: u64 = 5000;
const MAX_TEXT: usize = 4000;
const MAX_CONTROLS: usize = 60;
const MAX_PAGE_HEIGHT: u32 = 5000;
pub const MAX_SCREENSHOT_BYTES: usize = 675_000;
const QUALITIES: [(u32, f64); 4] = [(80, 1.0), (55, 1.0), (30, 1.0), (40, 0.5)];
const LAST_SCREENSHOT: &str = "end";
const RECORDING_PART_BYTES: usize = 512 * 1024;

pub struct Page<'a> {
    cdp: &'a Cdp,
    session: String,
    frame: String,
    viewport: Viewport,
    observer: Arc<Observer>,
    reach: Arc<Reach>,
    on_media: OnMedia,
    camera: Mutex<()>,
}

fn field<'v>(value: &'v Value, pointer: &str) -> Result<&'v str, String> {
    value.pointer(pointer).and_then(Value::as_str).ok_or_else(|| "the browser gave an unexpected answer".to_string())
}

fn found(answer: &Value, target: &str) -> Result<(), String> {
    answer["error"].as_str().map_or(Ok(()), |why| Err(format!("\"{target}\" {why}")))
}

fn point(answer: &Value) -> Option<(f64, f64)> {
    Some((answer["x"].as_f64()?, answer["y"].as_f64()?))
}

impl<'a> Page<'a> {
    pub async fn open(cdp: &'a Cdp, viewport: Viewport, observer: Arc<Observer>, reach: Arc<Reach>, on_media: OnMedia) -> Result<Self, String> {
        cdp.call(None, "Browser.setDownloadBehavior", json!({"behavior": "deny"})).await?;
        let target = cdp.call(None, "Target.createTarget", json!({"url": "about:blank"})).await?;
        let attached = cdp.call(None, "Target.attachToTarget", json!({"targetId": field(&target, "/targetId")?, "flatten": true})).await?;
        let session = field(&attached, "/sessionId")?.to_string();
        let tree = cdp.call(Some(&session), "Page.getFrameTree", json!({})).await?;
        let frame = field(&tree, "/frameTree/frame/id")?.to_string();
        observer.follow(&session, &frame);
        let page = Self { cdp, session, frame, viewport, observer, reach, on_media, camera: Mutex::new(()) };
        for domain in ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable"] {
            page.call(domain, json!({})).await?;
        }
        page.call("Target.setAutoAttach", json!({"autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true})).await?;
        let screen = viewport.screen();
        let metrics = json!({"width": screen.width, "height": screen.height, "deviceScaleFactor": screen.scale, "mobile": screen.touch});
        page.call("Emulation.setDeviceMetricsOverride", metrics).await?;
        page.call("Emulation.setTouchEmulationEnabled", json!({"enabled": screen.touch})).await?;
        Ok(page)
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.cdp.call(Some(&self.session), method, params).await
    }

    async fn script(&self, command: Value) -> Result<Value, String> {
        let world = self.call("Page.createIsolatedWorld", json!({"frameId": self.frame, "worldName": "hive5"})).await?;
        let expression = format!("({SCRIPT})({command})");
        let evaluated = self
            .call(
                "Runtime.evaluate",
                json!({"expression": expression, "contextId": world["executionContextId"], "returnByValue": true, "timeout": SCRIPT_TIMEOUT_MS}),
            )
            .await?;
        if evaluated.get("exceptionDetails").is_some() {
            return Err("the page could not be read".into());
        }
        Ok(evaluated["result"]["value"].clone())
    }

    async fn address(&self) -> Result<String, String> {
        let tree = self.call("Page.getFrameTree", json!({})).await?;
        let frame = &tree["frameTree"]["frame"];
        let url = frame["unreachableUrl"].as_str().or_else(|| frame["url"].as_str()).unwrap_or("");
        Ok(format!("{url}{}", frame["urlFragment"].as_str().unwrap_or("")))
    }

    fn shown(&self, url: &str) -> String {
        shown_address(url, &self.reach.origin())
    }

    async fn stay_within_reach(&self) -> Result<(), String> {
        let url = self.address().await?;
        if url == "about:blank" || self.reach.allows(&url) {
            return Ok(());
        }
        self.call("Page.navigate", json!({"url": "about:blank"})).await?;
        Err(format!("the page went to {}, which this run may not open", self.shown(&url)))
    }

    async fn settle(&self) {
        let started = Instant::now();
        let mut loaded: Option<Instant> = None;
        while started.elapsed() < LOAD_TIMEOUT {
            tokio::time::sleep(POLL).await;
            if self.observer.is_loading() {
                loaded = None;
                continue;
            }
            let since = *loaded.get_or_insert_with(Instant::now);
            if self.observer.is_quiet_for(QUIET) {
                return;
            }
            if since.elapsed() > REQUESTS_TIMEOUT {
                self.observer.stop_waiting_for_open_requests();
                return;
            }
        }
    }

    async fn follow(&self, steps: &[Step], done: usize, pause: Duration) -> Option<StepError> {
        for (i, step) in steps.iter().enumerate().skip(done) {
            if let Err(message) = self.step(step).await {
                return Some(StepError { step: i + 1, message: crate::util::truncate_chars(&message, 500) });
            }
            tokio::time::sleep(pause).await;
        }
        None
    }

    async fn film_steps(&self, steps: &[Step], done: usize) -> Option<StepError> {
        tokio::time::sleep(PAUSE_BETWEEN_STEPS).await;
        self.follow(steps, done, PAUSE_BETWEEN_STEPS).await
    }

    async fn film(&self, recording: &mut Recording) -> Infallible {
        loop {
            if !recording.is_full() {
                self.add_frame(recording).await;
            }
            tokio::time::sleep(FRAME_EVERY).await;
        }
    }

    async fn add_frame(&self, recording: &mut Recording) {
        let _camera = self.camera.lock().await;
        let shot = self.call("Page.captureScreenshot", json!({"format": "webp", "quality": FRAME_QUALITY, "optimizeForSpeed": true})).await;
        let picture = shot.ok().and_then(|s| base64::engine::general_purpose::STANDARD.decode(s["data"].as_str()?).ok());
        if let Some(picture) = picture {
            recording.add(&picture);
        }
    }

    async fn follow_and_record(&self, steps: &[Step]) -> (Option<StepError>, Option<RecordingInfo>) {
        let opening = &steps[..steps.len().min(1)];
        if let Some(error) = self.follow(opening, 0, Duration::ZERO).await {
            return (Some(error), None);
        }
        let mut recording = Recording::start();
        let step_error = tokio::select! {
            error = self.film_steps(steps, opening.len()) => error,
            never = self.film(&mut recording) => match never {},
        };
        self.add_frame(&mut recording).await;
        let Some((info, bytes)) = recording.finish() else { return (step_error, None) };
        for part in bytes.chunks(RECORDING_PART_BYTES) {
            let data_base64 = base64::engine::general_purpose::STANDARD.encode(part);
            (self.on_media)(Media::RecordingPart(RecordingPart { viewport: self.viewport, data_base64 }));
        }
        (step_error, Some(info))
    }

    pub async fn run(self, steps: &[Step], record: bool) -> ViewResult {
        let (mut step_error, recording) = if record { self.follow_and_record(steps).await } else { (self.follow(steps, 0, Duration::ZERO).await, None) };
        let wants_a_last_look = step_error.is_some() || !steps.iter().any(|s| matches!(s, Step::Screenshot { .. }));
        if wants_a_last_look {
            if let Err(message) = self.screenshot(LAST_SCREENSHOT, false).await {
                step_error = step_error.or(Some(StepError { step: steps.len(), message }));
            }
        }
        self.describe(step_error, recording).await
    }

    async fn step(&self, step: &Step) -> Result<(), String> {
        match step {
            Step::Open { path } => self.navigate(path).await?,
            Step::Click { target } => {
                let _no_picture_meanwhile = self.camera.lock().await;
                let answer = self.script(json!({"name": "locate", "target": target})).await?;
                found(&answer, target)?;
                self.click(point(&answer).ok_or("the page could not be read")?).await?;
            }
            Step::Type { target, text } => {
                let _no_picture_meanwhile = self.camera.lock().await;
                self.fill(target, text).await?;
            }
            Step::Press { key } => {
                let _no_picture_meanwhile = self.camera.lock().await;
                self.press(*key).await?;
            }
            Step::Wait { ms, text } => self.wait(*ms, text.as_deref()).await?,
            Step::Screenshot { name, full_page } => return self.screenshot(name.as_deref().unwrap_or("screenshot"), *full_page).await,
        }
        self.settle().await;
        self.stay_within_reach().await
    }

    async fn navigate(&self, path: &str) -> Result<(), String> {
        let base = reqwest::Url::parse(&self.reach.origin()).map_err(|e| e.to_string())?;
        let url = base.join(path).map_err(|_| "this is not an address")?;
        if !self.reach.allows(url.as_str()) || !matches!(url.scheme(), "http" | "https") {
            return Err(format!("{} is not an address this run may open", self.shown(url.as_str())));
        }
        self.observer.starts_loading();
        let answer = self.call("Page.navigate", json!({"url": url.as_str()})).await?;
        answer["errorText"].as_str().filter(|e| !e.is_empty()).map_or(Ok(()), |e| Err(format!("the page did not open: {e}")))
    }

    async fn click(&self, (x, y): (f64, f64)) -> Result<(), String> {
        let mouse = |kind: &str, buttons: u32| json!({"type": kind, "x": x, "y": y, "button": if buttons > 0 || kind == "mouseReleased" { "left" } else { "none" }, "buttons": buttons, "clickCount": u32::from(kind != "mouseMoved")});
        for (kind, buttons) in [("mouseMoved", 0), ("mousePressed", 1), ("mouseReleased", 0)] {
            self.call("Input.dispatchMouseEvent", mouse(kind, buttons)).await?;
        }
        Ok(())
    }

    async fn fill(&self, target: &str, text: &str) -> Result<(), String> {
        let answer = self.script(json!({"name": "fill", "target": target, "text": text})).await?;
        found(&answer, target)?;
        let Some(place) = point(&answer) else { return Ok(()) };
        self.click(place).await?;
        found(&self.script(json!({"name": "select_all", "target": target})).await?, target)?;
        if text.is_empty() {
            return self.press(Key::Delete).await;
        }
        self.call("Input.insertText", json!({"text": text})).await.map(|_| ())
    }

    async fn press(&self, key: Key) -> Result<(), String> {
        let stroke = key.stroke();
        let event = |kind: &str| json!({"type": kind, "key": stroke.key, "code": stroke.code, "windowsVirtualKeyCode": stroke.virtual_key});
        let mut down = event(if stroke.text.is_some() { "keyDown" } else { "rawKeyDown" });
        if let Some(text) = stroke.text {
            down["text"] = json!(text);
        }
        self.call("Input.dispatchKeyEvent", down).await?;
        self.call("Input.dispatchKeyEvent", event("keyUp")).await.map(|_| ())
    }

    async fn wait(&self, ms: Option<u64>, text: Option<&str>) -> Result<(), String> {
        let Some(text) = text else {
            tokio::time::sleep(Duration::from_millis(ms.unwrap_or(0))).await;
            return Ok(());
        };
        let deadline = Instant::now() + Duration::from_millis(ms.unwrap_or(DEFAULT_TEXT_WAIT_MS));
        loop {
            if self.script(json!({"name": "has_text", "text": text})).await.is_ok_and(|a| a["found"] == true) {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(format!("\"{text}\" did not appear on the page"));
            }
            tokio::time::sleep(QUIET).await;
        }
    }

    async fn screenshot(&self, name: &str, full_page: bool) -> Result<(), String> {
        let _camera = self.camera.lock().await;
        let screen = self.viewport.screen();
        let height = if full_page {
            let wanted = self.script(json!({"name": "height"})).await?["height"].as_u64().unwrap_or(0);
            u32::try_from(wanted).unwrap_or(MAX_PAGE_HEIGHT).clamp(screen.height, MAX_PAGE_HEIGHT)
        } else {
            screen.height
        };
        let address = self.shown(&self.address().await?);
        for (quality, scale) in QUALITIES {
            let mut params = json!({"format": "webp", "quality": quality, "captureBeyondViewport": full_page});
            if full_page || scale < 1.0 {
                params["clip"] = json!({"x": 0, "y": 0, "width": screen.width, "height": height, "scale": scale});
            }
            let shot = self.call("Page.captureScreenshot", params).await?;
            let data = field(&shot, "/data")?;
            let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| "the browser gave an unreadable screenshot")?;
            if bytes.len() > MAX_SCREENSHOT_BYTES {
                continue;
            }
            let halves = if scale < 1.0 { 2 } else { 1 };
            (self.on_media)(Media::Screenshot(Screenshot {
                viewport: self.viewport,
                name: name.to_string(),
                address,
                width: screen.width * screen.scale / halves,
                height: height * screen.scale / halves,
                mime_type: "image/webp",
                data_base64: data.to_string(),
            }));
            return Ok(());
        }
        Err("the screenshot is too large".into())
    }

    async fn describe(self, step_error: Option<StepError>, recording: Option<RecordingInfo>) -> ViewResult {
        let address = self.address().await.map(|url| self.shown(&url)).unwrap_or_default();
        let page = self.script(json!({"name": "describe", "maxText": MAX_TEXT, "maxControls": MAX_CONTROLS})).await.unwrap_or(Value::Null);
        let (console_errors, failed_requests) = self.observer.findings();
        ViewResult {
            viewport: self.viewport,
            address,
            title: page["title"].as_str().unwrap_or("").to_string(),
            text: page["text"].as_str().unwrap_or("").to_string(),
            controls: page["controls"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect(),
            console_errors,
            failed_requests,
            step_error,
            recording,
        }
    }
}
