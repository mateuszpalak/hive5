use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinSet;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;

use super::ws_queue::WsTx;
use super::{connect_with, Connection, Runner};
use crate::environment::RunningApp;

const MAX_PREVIEWS: usize = 3;
const MAX_CONNECTIONS: usize = 40;
const MAX_OPEN: Duration = Duration::from_secs(60 * 60);
const APP_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
const PING_EVERY: Duration = Duration::from_secs(30);
const CHUNK_BYTES: usize = 32 * 1024;
const BYTES_PER_SECOND: u32 = 4 * 1024 * 1024;
const BURST: Duration = Duration::from_secs(1);
const CONNECTION_HEADER: &str = "x-hive5-preview-connection";

#[derive(Default)]
pub(super) struct Previews {
    open: HashMap<String, OpenPreview>,
    pace: Arc<Pace>,
}

struct OpenPreview {
    connect: mpsc::Sender<String>,
    _ends_when_dropped: JoinSet<()>,
}

struct Tunnel {
    preview_id: String,
    port: u16,
    server: Connection,
    tx: WsTx,
    pace: Arc<Pace>,
}

impl Tunnel {
    fn send(&self, msg: &Value) {
        self.tx.send(Message::Text(msg.to_string().into()));
    }

    fn refuse(&self, connection_id: &str) {
        self.send(&json!({"t": "preview.refused", "previewId": self.preview_id, "connectionId": connection_id}));
    }
}

#[derive(Default)]
struct Pace {
    paid_until: Mutex<Option<Instant>>,
}

impl Pace {
    async fn take(&self, bytes: usize) {
        let cost = Duration::from_secs(1).mul_f64(bytes as f64 / f64::from(BYTES_PER_SECOND));
        let paid_until = {
            let mut paid_until = self.paid_until.lock().unwrap_or_else(PoisonError::into_inner);
            let next = paid_until.map_or_else(Instant::now, |at| at.max(Instant::now())) + cost;
            *paid_until = Some(next);
            next
        };
        tokio::time::sleep_until(paid_until - BURST).await;
    }
}

impl Previews {
    pub(super) fn close_all(&mut self) {
        self.open.clear();
    }
}

impl Runner {
    pub(super) fn on_preview(&mut self, t: &str, run_id: &str, v: &Value) {
        let Some(preview_id) = v.get("previewId").and_then(Value::as_str).filter(|id| is_id(id)) else { return };
        match t {
            "preview.open" => self.open_preview(preview_id, run_id, v.get("expiresInMs").and_then(Value::as_u64).unwrap_or(0)),
            "preview.connect" => {
                let Some(connection_id) = v.get("connectionId").and_then(Value::as_str).filter(|id| is_id(id)) else { return };
                let asked = self.previews.open.get(preview_id).is_some_and(|p| p.connect.try_send(connection_id.to_string()).is_ok());
                if !asked {
                    self.send(&json!({"t": "preview.refused", "previewId": preview_id, "connectionId": connection_id}));
                }
            }
            _ => {
                if self.previews.open.remove(preview_id).is_some() {
                    tracing::info!(preview = %preview_id, "the preview was closed");
                }
            }
        }
    }

    fn open_preview(&mut self, preview_id: &str, run_id: &str, expires_in_ms: u64) {
        self.previews.open.retain(|_, p| !p.connect.is_closed());
        let refuse = |reason: &str| self.send(&json!({"t": "preview.closed", "previewId": preview_id, "reason": reason}));
        if self.previews.open.contains_key(preview_id) || self.previews.open.len() >= MAX_PREVIEWS {
            return refuse("busy");
        }
        let Some(app) = self.d.environments.app_of(run_id) else { return refuse("not_ready") };
        let Some(running) = app.borrow().clone() else { return refuse("not_ready") };
        let Some(tx) = self.ws_tx.clone() else { return };
        let tunnel = Arc::new(Tunnel {
            preview_id: preview_id.to_string(),
            port: running.device_port,
            server: Connection { url: format!("{}/preview", self.conn.url), server: self.conn.server.clone(), token: self.conn.token.clone() },
            tx,
            pace: self.previews.pace.clone(),
        });
        tunnel.send(&json!({"t": "preview.opened", "previewId": preview_id, "appPort": running.app_port}));
        tracing::info!(preview = %preview_id, run = %run_id, "the device owner opened a preview of the application");
        let (connect, asked) = mpsc::channel(MAX_CONNECTIONS);
        let deadline = Instant::now() + Duration::from_millis(expires_in_ms).min(MAX_OPEN);
        let mut task = JoinSet::new();
        task.spawn(async move {
            let reason = serve(&tunnel, app, asked, deadline).await;
            tracing::info!(preview = %tunnel.preview_id, reason, "the preview ended");
            tunnel.send(&json!({"t": "preview.closed", "previewId": tunnel.preview_id, "reason": reason}));
        });
        self.previews.open.insert(preview_id.to_string(), OpenPreview { connect, _ends_when_dropped: task });
    }
}

fn is_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

async fn serve(tunnel: &Arc<Tunnel>, mut app: watch::Receiver<Option<RunningApp>>, mut asked: mpsc::Receiver<String>, deadline: Instant) -> &'static str {
    let mut connections = JoinSet::new();
    let app_ended = app.wait_for(|a| a.as_ref().is_none_or(|a| a.device_port != tunnel.port));
    tokio::pin!(app_ended);
    loop {
        tokio::select! {
            _ = &mut app_ended => return "app_ended",
            () = tokio::time::sleep_until(deadline) => return "expired",
            Some(_) = connections.join_next() => {}
            id = asked.recv() => match id {
                None => return "closed",
                Some(id) if connections.len() >= MAX_CONNECTIONS => tunnel.refuse(&id),
                Some(id) => {
                    connections.spawn(carry(tunnel.clone(), id));
                }
            },
        }
    }
}

async fn carry(tunnel: Arc<Tunnel>, connection_id: String) {
    let app = tokio::time::timeout(APP_CONNECT_TIMEOUT, TcpStream::connect((Ipv4Addr::LOCALHOST, tunnel.port))).await;
    let Ok(Ok(app)) = app else { return tunnel.refuse(&connection_id) };
    let Ok(ws) = connect_with(&tunnel.server, &[(CONNECTION_HEADER, &connection_id)]).await else {
        return tunnel.refuse(&connection_id);
    };
    let _ = app.set_nodelay(true);
    let (mut from_app, mut to_app) = app.into_split();
    let (mut to_server, mut from_server) = ws.split();
    let upload = async {
        while let Some(Ok(message)) = from_server.next().await {
            match message {
                Message::Binary(bytes) => {
                    tunnel.pace.take(bytes.len()).await;
                    if to_app.write_all(&bytes).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    };
    let download = async {
        let mut buffer = vec![0; CHUNK_BYTES];
        let mut ping = tokio::time::interval(PING_EVERY);
        loop {
            let message = tokio::select! {
                read = from_app.read(&mut buffer) => match read {
                    Ok(n) if n > 0 => {
                        tunnel.pace.take(n).await;
                        Message::Binary(buffer[..n].to_vec().into())
                    }
                    _ => break,
                },
                _ = ping.tick() => Message::Ping(Vec::new().into()),
            };
            if to_server.send(message).await.is_err() {
                return;
            }
        }
        let _ = tokio::time::timeout(CLOSE_TIMEOUT, to_server.close()).await;
    };
    tokio::select! {
        () = upload => {}
        () = download => {}
    }
}

#[cfg(test)]
mod tests {
    use super::{is_id, Pace, BYTES_PER_SECOND};
    use std::time::Duration;
    use tokio::time::Instant;

    #[tokio::test]
    async fn the_pace_lets_a_burst_through_and_then_slows_down() {
        let pace = Pace::default();
        let started = Instant::now();
        pace.take(BYTES_PER_SECOND as usize / 2).await;
        assert!(started.elapsed() < Duration::from_millis(200), "a burst waits for nothing");
        pace.take(BYTES_PER_SECOND as usize).await;
        assert!(started.elapsed() >= Duration::from_millis(450), "{:?}", started.elapsed());
    }

    #[test]
    fn ids_cannot_carry_a_header_or_a_path() {
        assert!(is_id("8b0a7a52-6d8e-4f0f-9d5c-3f6f6f1f0a11"));
        for bad in ["", "a b", "a\r\nx: y", "../x", &"a".repeat(65)] {
            assert!(!is_id(bad), "{bad:?}");
        }
    }
}
