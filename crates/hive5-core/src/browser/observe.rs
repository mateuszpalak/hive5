use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::cdp::{Event, Outgoing};
use super::network::Reach;
use super::FailedRequest;

const MAX_CONSOLE_ERRORS: usize = 50;
const MAX_FAILED_REQUESTS: usize = 50;
const MAX_REQUESTS_FOLLOWED: usize = 5000;
const MAX_LINE: usize = 500;
const ICON_NOBODY_ASKED_FOR: &str = "/favicon.ico";
const MAX_URL: usize = 500;
const DOMAINS: [&str; 4] = ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable"];

struct Request {
    method: String,
    url: String,
}

#[derive(Default)]
struct State {
    main_session: Option<String>,
    main_frame: Option<String>,
    loading: bool,
    last_activity: Option<Instant>,
    open_requests: HashSet<String>,
    requests: HashMap<String, Request>,
    console_errors: Vec<String>,
    failed: Vec<FailedRequest>,
}

pub struct Observer {
    state: Mutex<State>,
    reach: Arc<Reach>,
}

pub fn shown_address(url: &str, origin: &str) -> String {
    let short = url.strip_prefix(origin).filter(|rest| rest.starts_with(['/', '?', '#'])).unwrap_or(url);
    let without_values = short.split_once(['?', '#']).map_or_else(|| short.to_string(), |(path, _)| format!("{path}?..."));
    let inline = ["data:", "blob:"].iter().any(|scheme| without_values.starts_with(scheme));
    crate::util::truncate_chars(&without_values, if inline { 40 } else { MAX_URL })
}

fn text_of(value: &Value) -> Option<String> {
    let described = value.get("description").and_then(Value::as_str);
    match value.get("value") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(v) if !v.is_null() => Some(v.to_string()),
        _ => described.map(str::to_string),
    }
}

impl Observer {
    pub fn new(reach: Arc<Reach>) -> Self {
        Self { state: Mutex::default(), reach }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn follow(&self, session: &str, main_frame: &str) {
        let mut state = self.lock();
        state.main_session = Some(session.to_string());
        state.main_frame = Some(main_frame.to_string());
    }

    pub fn starts_loading(&self) {
        let mut state = self.lock();
        state.loading = true;
        state.open_requests.clear();
        state.last_activity = Some(Instant::now());
    }

    pub fn is_loading(&self) -> bool {
        self.lock().loading
    }

    pub fn is_quiet_for(&self, quiet: Duration) -> bool {
        let state = self.lock();
        state.open_requests.is_empty() && state.last_activity.is_none_or(|t| t.elapsed() >= quiet)
    }

    pub fn stop_waiting_for_open_requests(&self) {
        self.lock().open_requests.clear();
    }

    pub fn findings(&self) -> (Vec<String>, Vec<FailedRequest>) {
        let state = self.lock();
        (state.console_errors.clone(), state.failed.clone())
    }

    pub fn on_event(&self, out: &Outgoing, event: &Event<'_>) {
        let p = event.params;
        match event.method {
            "Target.attachedToTarget" => Self::join_target(out, p),
            "Page.javascriptDialogOpening" => {
                let leaving = p["type"] == "beforeunload";
                out.post(event.session, "Page.handleJavaScriptDialog", &json!({"accept": leaving}));
            }
            "Page.frameStartedLoading" => self.main_frame_loads(event, true),
            "Page.frameStoppedLoading" => self.main_frame_loads(event, false),
            "Runtime.consoleAPICalled" if matches!(p["type"].as_str(), Some("error" | "assert")) => {
                let parts: Vec<String> = p["args"].as_array().into_iter().flatten().filter_map(text_of).collect();
                self.console_error(&parts.join(" "));
            }
            "Runtime.exceptionThrown" => {
                let details = &p["exceptionDetails"];
                let text = text_of(&details["exception"]).or_else(|| details["text"].as_str().map(str::to_string));
                self.console_error(&text.unwrap_or_else(|| "Uncaught error".into()));
            }
            "Log.entryAdded" if p["entry"]["level"] == "error" && p["entry"]["source"] != "network" => {
                self.console_error(p["entry"]["text"].as_str().unwrap_or(""));
            }
            method if method.starts_with("Network.") => self.on_network(method, p),
            _ => {}
        }
    }

    fn join_target(out: &Outgoing, p: &Value) {
        let Some(session) = p["sessionId"].as_str() else { return };
        for domain in DOMAINS {
            out.post(Some(session), domain, &json!({}));
        }
        out.post(Some(session), "Target.setAutoAttach", &json!({"autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true}));
        out.post(Some(session), "Runtime.runIfWaitingForDebugger", &json!({}));
    }

    fn main_frame_loads(&self, event: &Event<'_>, loading: bool) {
        let mut state = self.lock();
        if state.main_session.as_deref() == event.session && state.main_frame.as_deref() == event.params["frameId"].as_str() {
            state.loading = loading;
            state.last_activity = Some(Instant::now());
        }
    }

    fn console_error(&self, text: &str) {
        let mut state = self.lock();
        if state.console_errors.len() < MAX_CONSOLE_ERRORS && !text.is_empty() {
            state.console_errors.push(crate::util::truncate_chars(text, MAX_LINE));
        }
    }

    fn failed(&self, state: &mut State, request: Request, status: Option<u16>, error: Option<String>) {
        let reachable = self.reach.allows(&request.url);
        if status == Some(404) && request.url == format!("{}{ICON_NOBODY_ASKED_FOR}", self.reach.origin()) {
            return;
        }
        let blocked = request.url.split_once(':').is_some_and(|(scheme, _)| matches!(scheme, "http" | "https" | "ws" | "wss")) && !reachable;
        let failure = FailedRequest {
            method: request.method,
            url: shown_address(&request.url, &self.reach.origin()),
            status: status.filter(|_| !blocked),
            error: error.filter(|_| !blocked).map(|e| crate::util::truncate_chars(&e, MAX_LINE)),
            blocked,
        };
        if state.failed.len() < MAX_FAILED_REQUESTS && !state.failed.contains(&failure) {
            state.failed.push(failure);
        }
    }

    fn on_network(&self, method: &str, p: &Value) {
        let Some(id) = p["requestId"].as_str() else { return };
        let mut state = self.lock();
        match method {
            "Network.requestWillBeSent" | "Network.webSocketCreated" => {
                let socket = method == "Network.webSocketCreated";
                let url = if socket { &p["url"] } else { &p["request"]["url"] };
                let verb = if socket { "WS" } else { p["request"]["method"].as_str().unwrap_or("GET") };
                if state.requests.len() >= MAX_REQUESTS_FOLLOWED {
                    return;
                }
                state.requests.insert(id.to_string(), Request { method: verb.to_string(), url: url.as_str().unwrap_or("").to_string() });
                if !socket && p["type"] != "EventSource" {
                    state.open_requests.insert(id.to_string());
                }
            }
            "Network.responseReceived" => {
                let status = p["response"]["status"].as_u64().and_then(|s| u16::try_from(s).ok()).unwrap_or(0);
                if status < 400 {
                    return;
                }
                if let Some(request) = state.requests.remove(id) {
                    self.failed(&mut state, request, Some(status), None);
                }
            }
            "Network.loadingFinished" => {
                state.open_requests.remove(id);
                state.requests.remove(id);
            }
            "Network.loadingFailed" | "Network.webSocketFrameError" => {
                state.open_requests.remove(id);
                let request = state.requests.remove(id);
                let error = p["errorText"].as_str().or_else(|| p["errorMessage"].as_str()).unwrap_or("failed").to_string();
                if let Some(request) = request.filter(|_| p["canceled"] != true) {
                    self.failed(&mut state, request, None, Some(error));
                }
            }
            _ => return,
        }
        state.last_activity = Some(Instant::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_loses_its_values_and_the_origin_of_the_app() {
        let origin = "http://127.0.0.1:3000";
        assert_eq!(shown_address("http://127.0.0.1:3000/a/b?token=secret", origin), "/a/b?...");
        assert_eq!(shown_address("http://127.0.0.1:30001/a", origin), "http://127.0.0.1:30001/a");
        assert_eq!(shown_address("https://example.com/x#frag", origin), "https://example.com/x?...");
        assert_eq!(shown_address(&format!("data:image/png;base64,{}", "A".repeat(4000)), origin).chars().count(), 40);
    }
}
