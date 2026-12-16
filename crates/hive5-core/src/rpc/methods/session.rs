use std::collections::BTreeMap;
use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use super::{parse, SessionIdParams};
use crate::daemon::{ApproveParams, Daemon, ReadParams};
use crate::error::{RpcError, RpcResult};
use crate::rpc::conn::{AttachMode, ConnHandle};
use crate::types::{Labels, SessionKind, SessionSendParams, SessionStartParams, SessionStatus};

pub(super) const METHODS: &[&str] = &[
    "session.start",
    "session.list",
    "session.get",
    "session.send",
    "session.interrupt",
    "session.kill",
    "session.read",
    "session.attach",
    "session.detach",
    "session.approve",
    "session.ack",
    "session.update",
];

pub(super) async fn handle(d: &Arc<Daemon>, conn: &Arc<ConnHandle>, method: &str, params: Value) -> RpcResult<Value> {
    match method {
        "session.start" => start(d, params).await,
        "session.list" => list(d, params),
        "session.get" => {
            let p: SessionIdParams = parse(params)?;
            Ok(json!({"session": d.get(&p.session_id)?.snapshot()}))
        }
        "session.send" => send(d, params).await,
        "session.interrupt" => interrupt(d, params).await,
        "session.kill" => kill(d, params).await,
        "session.read" => {
            let p: ReadParams = parse(params)?;
            let d = d.clone();
            tokio::task::spawn_blocking(move || d.read(&p)).await.map_err(|e| RpcError::internal(format!("session.read failed: {e}")))?
        }
        "session.attach" => attach(d, conn, params),
        "session.detach" => detach(d, conn, params),
        "session.approve" => approve(d, params),
        "session.ack" => {
            let p: SessionIdParams = parse(params)?;
            Ok(json!({"session": d.ack(&p.session_id)?}))
        }
        "session.update" => update(d, params),
        other => Err(RpcError::method_not_found(other)),
    }
}

async fn start(d: &Arc<Daemon>, params: Value) -> RpcResult<Value> {
    let p: SessionStartParams = parse(params)?;
    let (session, created) = d.start_session(p).await?;
    Ok(json!({"session": session, "created": created}))
}

fn list(d: &Daemon, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize, Default)]
    #[serde(rename_all = "camelCase")]
    struct P {
        kind: Option<SessionKind>,
        labels: Option<Labels>,
        status: Option<Vec<SessionStatus>>,
        include_exited: Option<bool>,
    }
    let p: P = parse(params)?;
    Ok(json!({"sessions": d.list(p.kind, p.labels.as_ref(), p.status.as_deref(), p.include_exited.unwrap_or(false))}))
}

async fn send(d: &Arc<Daemon>, params: Value) -> RpcResult<Value> {
    let p: SessionSendParams = parse(params)?;
    let (session, turn, queued) = d.send(p).await?;
    Ok(json!({"session": session, "turn": turn, "queued": queued}))
}

async fn interrupt(d: &Arc<Daemon>, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        session_id: String,
        reason: Option<String>,
    }
    let p: P = parse(params)?;
    Ok(json!({"session": d.interrupt(&p.session_id, p.reason).await?}))
}

async fn kill(d: &Arc<Daemon>, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        session_id: String,
        signal: Option<String>,
        remove: Option<bool>,
    }
    let p: P = parse(params)?;
    let signal = crate::signal::StopSignal::parse(p.signal.as_deref())?;
    Ok(json!({"session": d.kill(&p.session_id, signal, p.remove.unwrap_or(false)).await?}))
}

fn attach(d: &Daemon, conn: &Arc<ConnHandle>, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        session_id: String,
        mode: Option<String>,
        force: Option<bool>,
    }
    let p: P = parse(params)?;
    let mode = match p.mode.as_deref() {
        None | Some("observe") => AttachMode::Observe,
        Some("control") => AttachMode::Control,
        Some(other) => return Err(RpcError::invalid_params(format!("Unknown mode {other}"))),
    };
    d.attach(conn, &p.session_id, mode, p.force.unwrap_or(false))
}

fn detach(d: &Daemon, conn: &ConnHandle, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        attachment_id: String,
    }
    let p: P = parse(params)?;
    d.detach(conn, &p.attachment_id)?;
    Ok(json!({"ok": true}))
}

fn approve(d: &Daemon, params: Value) -> RpcResult<Value> {
    let p: ApproveParams = parse(params)?;
    if p.decision != "allow" && p.decision != "deny" {
        return Err(RpcError::invalid_params("decision must be allow or deny"));
    }
    Ok(json!({"session": d.approve(&p)?}))
}

fn update(d: &Daemon, params: Value) -> RpcResult<Value> {
    let raw = if params.is_null() { json!({}) } else { params };
    let p: SessionIdParams = parse(raw.clone())?;
    let name = match raw.get("name") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => Some(Some(s.clone())),
        Some(_) => return Err(RpcError::invalid_params("name must be text or null")),
    };
    let labels: Option<BTreeMap<String, Option<String>>> = match raw.get("labels") {
        None | Some(Value::Null) => None,
        Some(v) => Some(serde_json::from_value(v.clone()).map_err(|e| RpcError::invalid_params(e.to_string()))?),
    };
    Ok(json!({"session": d.update(&p.session_id, name, labels)?}))
}
