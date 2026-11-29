//! One client connection's outbound side: an ordered line queue (responses and notifications)
//! with a byte counter used for backpressure (docs/HIVE5-CORE.md §3).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::error::RpcError;
use crate::rpc::framing::encode_line;

/// Outbound buffer cap per connection.
pub const OUTBOUND_CAP: usize = 16 * 1024 * 1024;

#[derive(Debug)]
pub enum Outbound {
    Line(String),
    Close,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttachMode {
    Observe,
    Control,
}

#[derive(Debug, Clone)]
pub struct AttachmentInfo {
    pub session_id: String,
    pub mode: AttachMode,
}

pub struct ConnHandle {
    pub id: String,
    pub peer_uid: Option<u32>,
    tx: mpsc::UnboundedSender<Outbound>,
    queued: AtomicUsize,
    closed: AtomicBool,
    pub attachments: Mutex<HashMap<String, AttachmentInfo>>,
}

impl ConnHandle {
    pub fn new(id: String, peer_uid: Option<u32>) -> (std::sync::Arc<Self>, mpsc::UnboundedReceiver<Outbound>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let h = Self { id, peer_uid, tx, queued: AtomicUsize::new(0), closed: AtomicBool::new(false), attachments: Mutex::new(HashMap::new()) };
        (std::sync::Arc::new(h), rx)
    }

    pub fn queued_bytes(&self) -> usize {
        self.queued.load(Ordering::Relaxed)
    }

    /// Called by the writer after a line went out.
    pub fn sent(&self, bytes: usize) {
        self.queued.fetch_sub(bytes, Ordering::Relaxed);
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Relaxed)
    }

    pub fn send_line(&self, line: String) -> bool {
        if self.is_closed() {
            return false;
        }
        self.queued.fetch_add(line.len(), Ordering::Relaxed);
        let len = line.len();
        if self.tx.send(Outbound::Line(line)).is_err() {
            self.queued.fetch_sub(len, Ordering::Relaxed);
            return false;
        }
        true
    }

    /// Send unless the outbound buffer would exceed `cap` (false = dropped).
    pub fn send_capped(&self, line: String, cap: usize) -> bool {
        if self.queued_bytes() + line.len() > cap {
            return false;
        }
        self.send_line(line)
    }

    pub fn send_json(&self, v: &Value) -> bool {
        self.send_line(encode_line(v))
    }

    pub fn respond(&self, id: &Value, result: Value) {
        self.send_json(&json!({"jsonrpc": "2.0", "id": id, "result": result}));
    }

    pub fn respond_error(&self, id: &Value, err: &RpcError) {
        self.send_json(&json!({"jsonrpc": "2.0", "id": id, "error": err.to_json()}));
    }

    pub fn notification_line(method: &str, params: Value) -> String {
        encode_line(&json!({"jsonrpc": "2.0", "method": method, "params": params}))
    }

    pub fn notify(&self, method: &str, params: Value) -> bool {
        self.send_line(Self::notification_line(method, params))
    }

    /// Flush what is queued, then close the socket.
    pub fn close(&self) {
        if !self.closed.swap(true, Ordering::Relaxed) {
            let _ = self.tx.send(Outbound::Close);
        }
    }
}
