//! Minimal blocking-style JSON-RPC client over the daemon socket (CLI commands, tests).

use std::collections::VecDeque;
use std::path::Path;

use serde_json::{json, Value};
use tokio::io::{AsyncWriteExt, BufReader};

use crate::error::RpcError;
use crate::rpc::framing::{encode_line, LineReader};
use crate::types::{MAX_LINE_BYTES, PROTOCOL_VERSION, VERSION};

#[derive(Debug, thiserror::Error)]
pub enum ClientError {
    #[error("Hive Core nie odpowiada na {0}: {1}")]
    Unreachable(String, String),
    #[error("{0}")]
    Rpc(RpcError),
    #[error("połączenie z Hive Core zostało zerwane")]
    Closed,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

#[cfg(unix)]
type ReadHalf = tokio::net::unix::OwnedReadHalf;
#[cfg(unix)]
type WriteHalf = tokio::net::unix::OwnedWriteHalf;

pub struct Client {
    reader: LineReader<BufReader<ReadHalf>>,
    writer: WriteHalf,
    next_id: u64,
    notifications: VecDeque<Value>,
    pub hello: Value,
}

impl Client {
    /// Connect and perform `server.hello`.
    #[cfg(unix)]
    pub async fn connect(socket: &Path, client_name: &str) -> Result<Self, ClientError> {
        let stream = tokio::net::UnixStream::connect(socket).await.map_err(|e| ClientError::Unreachable(socket.display().to_string(), e.to_string()))?;
        let (r, w) = stream.into_split();
        let mut c =
            Self { reader: LineReader::new(BufReader::new(r), MAX_LINE_BYTES), writer: w, next_id: 1, notifications: VecDeque::new(), hello: Value::Null };
        let hello = c.call("server.hello", json!({"client": {"name": client_name, "version": VERSION}, "protocol": PROTOCOL_VERSION})).await?;
        c.hello = hello;
        Ok(c)
    }

    pub async fn send_raw(&mut self, msg: &Value) -> Result<(), ClientError> {
        self.writer.write_all(encode_line(msg).as_bytes()).await?;
        self.writer.flush().await?;
        Ok(())
    }

    async fn read_message(&mut self) -> Result<Value, ClientError> {
        loop {
            match self.reader.next_line().await {
                Ok(Some(l)) => {
                    if let Ok(v) = serde_json::from_slice::<Value>(&l) {
                        return Ok(v);
                    }
                }
                Ok(None) => return Err(ClientError::Closed),
                Err(_) => return Err(ClientError::Closed),
            }
        }
    }

    pub async fn call(&mut self, method: &str, params: Value) -> Result<Value, ClientError> {
        let id = self.next_id;
        self.next_id += 1;
        self.send_raw(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})).await?;
        loop {
            let msg = self.read_message().await?;
            if msg.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(err) = msg.get("error") {
                    return Err(ClientError::Rpc(RpcError::from_json(err)));
                }
                return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
            }
            if msg.get("method").is_some() && msg.get("id").is_none() {
                self.notifications.push_back(msg);
            }
        }
    }

    /// Next notification (`{method, params}`), waiting for it.
    pub async fn next_notification(&mut self) -> Result<Value, ClientError> {
        if let Some(n) = self.notifications.pop_front() {
            return Ok(n);
        }
        loop {
            let msg = self.read_message().await?;
            if msg.get("method").is_some() && msg.get("id").is_none() {
                return Ok(msg);
            }
        }
    }
}
