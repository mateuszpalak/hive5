use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
#[cfg(windows)]
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, Mutex};

use super::{Method, CLIENT_NAME, CONNECTION_LOST, MAX_LINE, PROTOCOL};
use crate::error::{CommandError, CommandResult};

async fn read_bounded_line<R: AsyncBufRead + Unpin>(reader: &mut R, buf: &mut Vec<u8>, max: usize) -> std::io::Result<bool> {
    buf.clear();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            return Ok(!buf.is_empty());
        }
        let (chunk, done) = match available.iter().position(|b| *b == b'\n') {
            Some(pos) => (&available[..=pos], true),
            None => (available, false),
        };
        let n = chunk.len();
        if buf.len() + n > max {
            return Ok(false);
        }
        buf.extend_from_slice(chunk);
        reader.consume(n);
        if done {
            return Ok(true);
        }
    }
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<CommandResult<Value>>>>>;

pub struct Conn {
    tx: mpsc::UnboundedSender<String>,
    pending: Pending,
    next_id: AtomicU64,
    pub(super) hello: Value,
    pub(super) alive: Arc<AtomicBool>,
}

impl Conn {
    pub(super) async fn call(&self, method: Method, params: Value) -> CommandResult<Value> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err(CommandError::core_unavailable(CONNECTION_LOST));
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (otx, orx) = oneshot::channel();
        self.pending.lock().await.insert(id, otx);
        let name = method.as_str();
        let msg = if params.is_null() {
            json!({"jsonrpc": "2.0", "id": id, "method": name})
        } else {
            json!({"jsonrpc": "2.0", "id": id, "method": name, "params": params})
        };
        if self.tx.send(format!("{msg}\n")).is_err() {
            self.pending.lock().await.remove(&id);
            return Err(CommandError::core_unavailable(CONNECTION_LOST));
        }
        match tokio::time::timeout(method.timeout(), orx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err(CommandError::core_unavailable(CONNECTION_LOST)),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(CommandError::timeout(format!("{name}: timed out")))
            }
        }
    }
}

#[cfg(unix)]
async fn open_stream(socket: &Path) -> std::io::Result<(Box<dyn tokio::io::AsyncRead + Send + Unpin>, Box<dyn tokio::io::AsyncWrite + Send + Unpin>)> {
    let s = tokio::net::UnixStream::connect(socket).await?;
    let (r, w) = s.into_split();
    Ok((Box::new(r), Box::new(w)))
}

#[cfg(windows)]
async fn open_stream(socket: &Path) -> std::io::Result<(Box<dyn tokio::io::AsyncRead + Send + Unpin>, Box<dyn tokio::io::AsyncWrite + Send + Unpin>)> {
    let mut attempt = 0;
    let c = loop {
        match tokio::net::windows::named_pipe::ClientOptions::new().open(socket) {
            Ok(c) => break c,
            Err(e) if e.raw_os_error() == Some(231) && attempt < 40 => {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Err(e) => return Err(e),
        }
    };
    let (r, w) = tokio::io::split(c);
    Ok((Box::new(r), Box::new(w)))
}

pub(super) async fn connect(app: &AppHandle, socket: &Path) -> Result<Conn, String> {
    let (reader, mut writer) = open_stream(socket).await.map_err(|e| e.to_string())?;
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let alive = Arc::new(AtomicBool::new(true));

    tauri::async_runtime::spawn({
        let alive = alive.clone();
        async move {
            while let Some(line) = rx.recv().await {
                if writer.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
            }
            alive.store(false, Ordering::SeqCst);
        }
    });

    tauri::async_runtime::spawn({
        let pending = pending.clone();
        let alive = alive.clone();
        let app = app.clone();
        async move {
            let mut lines = BufReader::with_capacity(64 * 1024, reader);
            let mut buf = Vec::new();
            loop {
                match read_bounded_line(&mut lines, &mut buf, MAX_LINE).await {
                    Ok(true) => {}
                    Ok(false) | Err(_) => break,
                }
                let Ok(msg) = serde_json::from_slice::<Value>(buf.trim_ascii_end()) else { continue };
                match msg.get("id").and_then(Value::as_u64) {
                    Some(id) if msg.get("method").is_none() => {
                        let waiting = pending.lock().await.remove(&id);
                        if let Some(tx) = waiting {
                            let res = match msg.get("error") {
                                Some(e) => Err(CommandError::from_rpc(e)),
                                None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
                            };
                            let _ = tx.send(res);
                        }
                    }
                    _ => forward_notification(&app, &msg),
                }
            }
            alive.store(false, Ordering::SeqCst);
            for (_, tx) in pending.lock().await.drain() {
                let _ = tx.send(Err(CommandError::core_unavailable(CONNECTION_LOST)));
            }
            let _ = app.emit("core://state", json!({"connected": false}));
        }
    });

    let conn = Conn { tx, pending, next_id: AtomicU64::new(1), hello: Value::Null, alive };
    let hello = conn
        .call(Method::ServerHello, json!({"client": {"name": CLIENT_NAME, "version": env!("CARGO_PKG_VERSION")}, "protocol": PROTOCOL}))
        .await
        .map_err(|e| e.message().to_string())?;
    if hello.get("protocol").and_then(Value::as_u64) != Some(PROTOCOL) {
        return Err("Incompatible Hive5 Core protocol version".into());
    }
    let conn = Conn { hello, ..conn };
    conn.call(Method::EventsSubscribe, json!({})).await.map_err(|e| e.message().to_string())?;
    Ok(conn)
}

fn forward_notification(app: &AppHandle, msg: &Value) {
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    match msg.get("method").and_then(Value::as_str) {
        Some("event") => {
            if let Some(e) = params.get("event") {
                let _ = app.emit("core://event", e.clone());
            }
        }
        Some("terminal.output") => {
            let _ = app.emit("core://terminal-output", params);
        }
        Some("session.detached") => {
            let _ = app.emit("core://detached", params);
        }
        Some(kind @ ("repo.clone.progress" | "repo.clone.done")) => {
            let _ = app.emit("core://repo-clone", json!({"kind": kind.trim_start_matches("repo.clone."), "data": params}));
        }
        _ => {}
    }
}

pub(super) fn decode<T: DeserializeOwned>(method: Method, value: Value) -> CommandResult<T> {
    serde_json::from_value(value).map_err(|e| CommandError::protocol(format!("Unexpected Hive5 Core response to {}: {e}", method.as_str())))
}
