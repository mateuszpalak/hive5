use std::sync::Arc;

use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{input_bytes, parse};
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::herdr_live::{LiveEvent, LiveMode, LiveRequest};
use crate::rpc::conn::{ConnHandle, OUTBOUND_CAP};
use crate::session::DetachReason;

pub(super) const METHODS: &[&str] =
    &["herdr.status", "herdr.sessions", "herdr.read", "herdr.attach", "herdr.input", "herdr.resize", "herdr.detach", "herdr.configure"];

pub(super) async fn handle(d: &Arc<Daemon>, conn: &Arc<ConnHandle>, method: &str, params: Value) -> RpcResult<Value> {
    match method {
        "herdr.status" => Ok(json!({"herdr": d.herdr.status()})),
        "herdr.sessions" => Ok(serde_json::to_value(d.herdr.snapshot()).unwrap_or(Value::Null)),
        "herdr.read" => read(d, params).await,
        "herdr.attach" => attach(d, conn, params).await,
        "herdr.input" => input(d, conn, params),
        "herdr.resize" => resize(d, conn, params),
        "herdr.detach" => detach(d, conn, params),
        "herdr.configure" => configure(d, params),
        other => Err(RpcError::method_not_found(other)),
    }
}

async fn read(d: &Daemon, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        session_id: String,
        lines: Option<u32>,
    }
    let p: P = parse(params)?;
    let text = d
        .herdr
        .read(&crate::herdr::HerdrEnv::from_process(), &p.session_id, p.lines)
        .await
        .map_err(|e| RpcError::invalid_state(ErrorReason::HerdrUnavailable, e))?;
    Ok(json!({"text": text}))
}

async fn attach(d: &Arc<Daemon>, conn: &Arc<ConnHandle>, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        session_id: String,
        mode: Option<LiveMode>,
        cols: Option<u16>,
        rows: Option<u16>,
        keep_size: Option<bool>,
    }
    let p: P = parse(params)?;
    let req = LiveRequest {
        mode: p.mode.unwrap_or(LiveMode::Observe),
        cols: p.cols.unwrap_or(120),
        rows: p.rows.unwrap_or(32),
        keep_size: p.keep_size.unwrap_or(false),
    };
    let env = crate::herdr::HerdrEnv::from_process();
    let (info, rx) = d.herdr_live.attach(&d.herdr, &env, &p.session_id, req, &conn.id).await?;
    forward_live(d.clone(), Arc::downgrade(conn), info.attachment_id.clone(), info.session_id.clone(), rx);
    serde_json::to_value(info).map_err(|e| RpcError::internal(e.to_string()))
}

fn input(d: &Daemon, conn: &ConnHandle, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        attachment_id: String,
        data: Option<String>,
        data_base64: Option<String>,
        keys: Option<Vec<String>>,
    }
    let p: P = parse(params)?;
    let bytes = input_bytes(p.data, p.data_base64, p.keys)?;
    d.herdr_live.input(&conn.id, &p.attachment_id, bytes)?;
    Ok(json!({"ok": true}))
}

fn resize(d: &Daemon, conn: &ConnHandle, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        attachment_id: String,
        cols: u16,
        rows: u16,
    }
    let p: P = parse(params)?;
    d.herdr_live.resize(&conn.id, &p.attachment_id, p.cols, p.rows)?;
    Ok(json!({"ok": true}))
}

fn detach(d: &Daemon, conn: &ConnHandle, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        attachment_id: String,
    }
    let p: P = parse(params)?;
    d.herdr_live.detach(&conn.id, &p.attachment_id)?;
    Ok(json!({"ok": true}))
}

fn configure(d: &Daemon, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize, Default)]
    struct P {
        export: Option<bool>,
        import: Option<bool>,
    }
    let p: P = parse(params)?;
    let mut cfg = crate::runner::RunnerConfig::load(&d.paths);
    if let Some(e) = p.export {
        cfg.herdr.export = e;
    }
    if let Some(i) = p.import {
        cfg.herdr.import = i;
    }
    cfg.save(&d.paths).map_err(|e| RpcError::internal(e.to_string()))?;
    d.refresh_herdr_settings();
    Ok(json!({"herdr": d.herdr.status()}))
}

fn forward_live(
    d: Arc<Daemon>,
    conn: std::sync::Weak<ConnHandle>,
    attachment_id: String,
    session_id: String,
    mut rx: tokio::sync::mpsc::UnboundedReceiver<LiveEvent>,
) {
    tokio::spawn(async move {
        let mut seq: u64 = 0;
        while let Some(ev) = rx.recv().await {
            let Some(c) = conn.upgrade() else { break };
            match ev {
                LiveEvent::Output(mut data) => {
                    while data.len() < 64 * 1024 {
                        match rx.try_recv() {
                            Ok(LiveEvent::Output(more)) => data.extend(more),
                            Ok(LiveEvent::Ended(r)) => {
                                send_output(&c, &attachment_id, &session_id, &mut seq, &data);
                                c.notify("session.detached", json!({"attachmentId": attachment_id, "sessionId": session_id, "reason": r}));
                                return;
                            }
                            Ok(LiveEvent::Resized { .. }) => {}
                            Err(_) => break,
                        }
                    }
                    if !send_output(&c, &attachment_id, &session_id, &mut seq, &data) {
                        let _ = d.herdr_live.detach(&c.id, &attachment_id);
                        c.notify("session.detached", json!({"attachmentId": attachment_id, "sessionId": session_id, "reason": DetachReason::Slow}));
                        return;
                    }
                }
                LiveEvent::Resized { .. } => {}
                LiveEvent::Ended(r) => {
                    c.notify("session.detached", json!({"attachmentId": attachment_id, "sessionId": session_id, "reason": r}));
                    return;
                }
            }
        }
    });
}

fn send_output(c: &ConnHandle, attachment_id: &str, session_id: &str, seq: &mut u64, data: &[u8]) -> bool {
    *seq += 1;
    let b64 = base64::engine::general_purpose::STANDARD.encode(data);
    let line =
        ConnHandle::notification_line("terminal.output", json!({"attachmentId": attachment_id, "sessionId": session_id, "outputSeq": *seq, "dataBase64": b64}));
    c.send_capped(line, OUTBOUND_CAP)
}
