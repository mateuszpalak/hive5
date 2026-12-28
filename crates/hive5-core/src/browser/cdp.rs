use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

const CALL_TIMEOUT: Duration = Duration::from_secs(25);
const MAX_MESSAGE: usize = 64 * 1024 * 1024;
const MESSAGE_END: u8 = 0;

type Answer = Result<Value, String>;

#[derive(Default)]
struct Waiting {
    closed: bool,
    calls: HashMap<u64, oneshot::Sender<Answer>>,
}

#[derive(Clone)]
pub struct Outgoing {
    next: Arc<AtomicU64>,
    messages: mpsc::UnboundedSender<Vec<u8>>,
}

impl Outgoing {
    pub fn post(&self, session: Option<&str>, method: &str, params: &Value) -> u64 {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let mut message = json!({"id": id, "method": method, "params": params});
        if let Some(session) = session {
            message["sessionId"] = json!(session);
        }
        let mut bytes = message.to_string().into_bytes();
        bytes.push(MESSAGE_END);
        let _ = self.messages.send(bytes);
        id
    }
}

pub struct Event<'a> {
    pub session: Option<&'a str>,
    pub method: &'a str,
    pub params: &'a Value,
}

pub struct Cdp {
    out: Outgoing,
    waiting: Arc<Mutex<Waiting>>,
    tasks: [JoinHandle<()>; 2],
}

fn lock(waiting: &Mutex<Waiting>) -> MutexGuard<'_, Waiting> {
    waiting.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn deliver(waiting: &Mutex<Waiting>, out: &Outgoing, on_event: &impl Fn(&Outgoing, Event<'_>), message: &Value) {
    if let Some(id) = message.get("id").and_then(Value::as_u64) {
        let Some(call) = lock(waiting).calls.remove(&id) else { return };
        let answer = message.get("error").map_or_else(
            || Ok(message.get("result").cloned().unwrap_or(Value::Null)),
            |e| Err(e.get("message").and_then(Value::as_str).unwrap_or("the browser refused a command").to_string()),
        );
        let _ = call.send(answer);
    } else if let Some(method) = message.get("method").and_then(Value::as_str) {
        let session = message.get("sessionId").and_then(Value::as_str);
        on_event(out, Event { session, method, params: message.get("params").unwrap_or(&Value::Null) });
    }
}

async fn read_messages(mut from_browser: UnixStream, mut on_message: impl FnMut(&Value)) {
    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = vec![0u8; 64 * 1024];
    while let Ok(n @ 1..) = from_browser.read(&mut chunk).await {
        let mut searched = buffer.len();
        buffer.extend_from_slice(&chunk[..n]);
        while let Some(end) = buffer[searched..].iter().position(|b| *b == MESSAGE_END).map(|i| searched + i) {
            if let Ok(message) = serde_json::from_slice::<Value>(&buffer[..end]) {
                on_message(&message);
            }
            buffer.drain(..=end);
            searched = 0;
        }
        if buffer.len() > MAX_MESSAGE {
            return;
        }
    }
}

impl Cdp {
    pub fn connect(mut to_browser: UnixStream, from_browser: UnixStream, on_event: impl Fn(&Outgoing, Event<'_>) + Send + Sync + 'static) -> Self {
        let (messages, mut queue) = mpsc::unbounded_channel::<Vec<u8>>();
        let out = Outgoing { next: Arc::new(AtomicU64::new(1)), messages };
        let waiting = Arc::new(Mutex::new(Waiting::default()));
        let writer = tokio::spawn(async move {
            while let Some(message) = queue.recv().await {
                if to_browser.write_all(&message).await.is_err() {
                    return;
                }
            }
        });
        let (answers, replies) = (waiting.clone(), out.clone());
        let reader = tokio::spawn(async move {
            read_messages(from_browser, |message| deliver(&answers, &replies, &on_event, message)).await;
            let mut left = lock(&answers);
            left.closed = true;
            left.calls.clear();
        });
        Self { out, waiting, tasks: [writer, reader] }
    }

    pub async fn call(&self, session: Option<&str>, method: &str, params: Value) -> Answer {
        let (answer, answered) = oneshot::channel();
        {
            let mut waiting = lock(&self.waiting);
            if waiting.closed {
                return Err("the browser is gone".into());
            }
            let id = self.out.post(session, method, &params);
            waiting.calls.insert(id, answer);
        }
        match tokio::time::timeout(CALL_TIMEOUT, answered).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err("the browser stopped".into()),
            Err(_) => Err(format!("the browser did not answer in time ({method})")),
        }
    }
}

impl Drop for Cdp {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn answers_events_and_the_end_are_told_apart() {
        let (ours_in, mut browser_out) = UnixStream::pair().unwrap();
        let (ours_out, mut browser_in) = UnixStream::pair().unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        let cdp = Cdp::connect(ours_out, ours_in, move |_, e| log.lock().unwrap().push((e.session.map(str::to_string), e.method.to_string())));
        let browser = tokio::spawn(async move {
            let mut got = vec![0u8; 4096];
            let n = browser_in.read(&mut got).await.unwrap();
            let call: Value = serde_json::from_slice(&got[..n - 1]).unwrap();
            assert_eq!((&call["method"], &call["sessionId"]), (&json!("Page.enable"), &json!("s1")));
            for part in ["{\"method\":\"Page.loaded\",\"sessionId\":\"s1\"}\0{\"id\":", "1,\"result\":{\"ok\":true}}\0"] {
                browser_out.write_all(part.as_bytes()).await.unwrap();
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let _ = browser_in.read(&mut got).await;
        });
        assert_eq!(cdp.call(Some("s1"), "Page.enable", json!({})).await.unwrap(), json!({"ok": true}));
        assert_eq!(*seen.lock().unwrap(), [(Some("s1".to_string()), "Page.loaded".to_string())]);
        assert!(cdp.call(None, "Browser.getVersion", json!({})).await.is_err(), "the browser went away");
        browser.await.unwrap();
        assert!(cdp.call(None, "Browser.getVersion", json!({})).await.is_err());
    }
}
