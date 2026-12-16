use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::error::RpcError;
use crate::rpc::framing::{encode_line, jsonrpc_envelope};

pub const OUTBOUND_CAP: usize = 16 * 1024 * 1024;
pub const RESPONSE_CAP: usize = 2 * OUTBOUND_CAP;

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

    pub fn send_capped(&self, line: String, cap: usize) -> bool {
        if self.queued_bytes() + line.len() > cap {
            return false;
        }
        self.send_line(line)
    }

    pub fn send_json(&self, v: &Value) -> bool {
        self.send_line(encode_line(v))
    }

    fn send_response(&self, v: &Value) -> bool {
        let line = encode_line(v);
        let queued = self.queued_bytes();
        if queued > 0 && queued.saturating_add(line.len()) > RESPONSE_CAP {
            tracing::warn!(conn = %self.id, queued, "the client does not read its responses; closing the connection");
            self.close();
            return false;
        }
        self.send_line(line)
    }

    pub fn respond(&self, id: &Value, result: Value) {
        self.send_response(&jsonrpc_envelope([("id", id.clone()), ("result", result)]));
    }

    pub fn respond_error(&self, id: &Value, err: &RpcError) {
        self.send_response(&json!({"jsonrpc": "2.0", "id": id, "error": err.to_json()}));
    }

    pub fn notification_line(method: &str, params: Value) -> String {
        encode_line(&jsonrpc_envelope([("method", Value::from(method)), ("params", params)]))
    }

    pub fn notify(&self, method: &str, params: Value) -> bool {
        self.send_line(Self::notification_line(method, params))
    }

    pub fn close(&self) {
        if !self.closed.swap(true, Ordering::Relaxed) {
            let _ = self.tx.send(Outbound::Close);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_client_that_never_reads_its_responses_is_closed() {
        let (conn, _rx) = ConnHandle::new("c".into(), None);
        let big = "x".repeat(RESPONSE_CAP / 3);
        conn.respond(&json!(1), json!(big));
        conn.respond(&json!(2), json!(big));
        assert!(!conn.is_closed());
        conn.respond(&json!(3), json!(big));
        assert!(conn.is_closed(), "the backlog went over the response cap");
    }
}
