use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};

use super::parse;
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::protocol::{HelloResult, CAPABILITIES, CONTRACT_REVISION};
use crate::rpc::conn::ConnHandle;
use crate::types::{PROTOCOL_VERSION, VERSION};

pub(super) const METHODS: &[&str] = &["server.hello", "server.status", "server.stop", "rpc.discover"];

pub(super) fn handle(d: &Arc<Daemon>, conn: &ConnHandle, method: &str, params: Value) -> RpcResult<Value> {
    match method {
        "server.hello" => hello(d, conn, &params),
        "server.status" => Ok(d.daemon_info()),
        "server.stop" => stop(d, params),
        "rpc.discover" => Ok(crate::openrpc::document()),
        other => Err(RpcError::method_not_found(other)),
    }
}

pub fn hello(d: &Daemon, conn: &ConnHandle, params: &Value) -> RpcResult<Value> {
    let protocol = params.get("protocol").and_then(Value::as_u64);
    if protocol != Some(PROTOCOL_VERSION as u64) {
        return Err(RpcError::unauthorized(
            ErrorReason::ProtocolMismatch,
            format!("Unsupported protocol version {}", protocol.map(|p| p.to_string()).unwrap_or_else(|| "?".into())),
        )
        .with("supported", json!([PROTOCOL_VERSION])));
    }
    if let Some(rev) = params.get("contractRevision").and_then(Value::as_u64) {
        if rev != u64::from(CONTRACT_REVISION) {
            tracing::info!(client = ?params.get("client"), client_revision = rev, revision = CONTRACT_REVISION, "client speaks another contract revision");
        }
    }
    let result = HelloResult {
        protocol: PROTOCOL_VERSION,
        version: VERSION.to_string(),
        daemon_id: d.daemon_id.clone(),
        started_at: d.started_at.clone(),
        features: d.features().into_iter().map(str::to_string).collect(),
        connection_id: conn.id.clone(),
        contract_revision: CONTRACT_REVISION,
        capabilities: CAPABILITIES.iter().map(|c| (*c).to_string()).collect(),
    };
    serde_json::to_value(result).map_err(|e| RpcError::internal(e.to_string()))
}

fn stop(d: &Arc<Daemon>, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize, Default)]
    #[serde(rename_all = "camelCase")]
    struct P {
        drain: Option<bool>,
        timeout_sec: Option<u64>,
    }
    let p: P = parse(params)?;
    let d2 = d.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        d2.shutdown(p.drain.unwrap_or(false), Duration::from_secs(p.timeout_sec.unwrap_or(60)), "stop").await;
    });
    Ok(json!({"stopping": true}))
}
