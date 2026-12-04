//! Method table (docs/HIVE5-CORE.md §5): parameter parsing and calls into the daemon.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::daemon::{ApproveParams, Daemon, ReadParams};
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::herdr_live::{LiveEvent, LiveMode, LiveRequest};
use crate::protocol::{HelloResult, CAPABILITIES, CONTRACT_REVISION};
use crate::rpc::conn::{AttachMode, ConnHandle, OUTBOUND_CAP};
use crate::session::DetachReason;
use crate::terminal::key_bytes;
use crate::types::*;

fn parse<T: DeserializeOwned>(params: Value) -> RpcResult<T> {
    let v = if params.is_null() { json!({}) } else { params };
    serde_json::from_value(v).map_err(|e| RpcError::invalid_params(format!("Invalid parameters: {e}")))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionIdParams {
    session_id: String,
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

/// Dispatch one request. `Ok(None)` = the method already wrote its response.
pub async fn dispatch(d: &Arc<Daemon>, conn: &Arc<ConnHandle>, method: &str, params: Value, id: &Value) -> RpcResult<Option<Value>> {
    let v = match method {
        "server.hello" => hello(d, conn, &params)?,
        "server.status" => d.daemon_info(),
        "server.stop" => {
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
            json!({"stopping": true})
        }
        "rpc.discover" => crate::openrpc::document(),
        "session.start" => {
            let p: SessionStartParams = parse(params)?;
            let (session, created) = d.start_session(p).await?;
            json!({"session": session, "created": created})
        }
        "session.list" => {
            #[derive(Deserialize, Default)]
            #[serde(rename_all = "camelCase")]
            struct P {
                kind: Option<SessionKind>,
                labels: Option<Labels>,
                status: Option<Vec<SessionStatus>>,
                include_exited: Option<bool>,
            }
            let p: P = parse(params)?;
            json!({"sessions": d.list(p.kind, p.labels.as_ref(), p.status.as_deref(), p.include_exited.unwrap_or(false))})
        }
        "session.get" => {
            let p: SessionIdParams = parse(params)?;
            json!({"session": d.get(&p.session_id)?.snapshot()})
        }
        "session.send" => {
            let p: SessionSendParams = parse(params)?;
            let (session, turn, queued) = d.send(p).await?;
            json!({"session": session, "turn": turn, "queued": queued})
        }
        "session.interrupt" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct P {
                session_id: String,
                reason: Option<String>,
            }
            let p: P = parse(params)?;
            json!({"session": d.interrupt(&p.session_id, p.reason).await?})
        }
        "session.kill" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct P {
                session_id: String,
                signal: Option<String>,
                remove: Option<bool>,
            }
            let p: P = parse(params)?;
            json!({"session": d.kill(&p.session_id, p.signal, p.remove.unwrap_or(false)).await?})
        }
        "session.read" => {
            let p: ReadParams = parse(params)?;
            d.read(p)?
        }
        "session.attach" => {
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
            d.attach(conn, &p.session_id, mode, p.force.unwrap_or(false))?
        }
        "session.detach" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct P {
                attachment_id: String,
            }
            let p: P = parse(params)?;
            d.detach(conn, &p.attachment_id)?;
            json!({"ok": true})
        }
        "session.approve" => {
            let p: ApproveParams = parse(params)?;
            if p.decision != "allow" && p.decision != "deny" {
                return Err(RpcError::invalid_params("decision must be allow or deny"));
            }
            json!({"session": d.approve(p)?})
        }
        "session.ack" => {
            let p: SessionIdParams = parse(params)?;
            json!({"session": d.ack(&p.session_id)?})
        }
        "session.update" => {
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
            json!({"session": d.update(&p.session_id, name, labels)?})
        }
        "terminal.input" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct P {
                session_id: String,
                data: Option<String>,
                data_base64: Option<String>,
                keys: Option<Vec<String>>,
            }
            let p: P = parse(params)?;
            let bytes = input_bytes(p.data, p.data_base64, p.keys)?;
            d.terminal_input(Some(&conn.id), &p.session_id, bytes)?;
            json!({"ok": true})
        }
        "terminal.resize" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct P {
                session_id: String,
                cols: u16,
                rows: u16,
            }
            let p: P = parse(params)?;
            d.terminal_resize(Some(&conn.id), &p.session_id, p.cols, p.rows)?;
            json!({"ok": true})
        }
        "events.subscribe" => {
            let f: EventFilter = parse(params)?;
            d.bus.subscribe_conn(conn, id, f)?;
            return Ok(None);
        }
        "events.unsubscribe" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct P {
                subscription_id: String,
            }
            let p: P = parse(params)?;
            if !d.bus.unsubscribe(&p.subscription_id, Some(&conn.id)) {
                return Err(RpcError::not_found(ErrorReason::SubscriptionNotFound, "No such subscription"));
            }
            json!({"ok": true})
        }
        "runner.status" => json!({"runner": d.runner_info()}),
        "runner.configure" => {
            let p: crate::runner::ConfigureParams = parse(params)?;
            json!({"runner": crate::runner::configure(d, p).await?})
        }
        "runner.disable" => {
            #[derive(Deserialize, Default)]
            struct P {
                forget: Option<bool>,
            }
            let p: P = parse(params)?;
            json!({"runner": crate::runner::disable(d, p.forget.unwrap_or(false)).await?})
        }
        // PLQ-587: report this device's provider logins to the server now (after a desktop login)
        "providers.report" => json!({"requested": d.report_providers()}),
        "herdr.status" => json!({"herdr": d.herdr.status()}),
        "herdr.sessions" => serde_json::to_value(d.herdr.snapshot()).unwrap_or(Value::Null),
        "herdr.read" => {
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
            json!({"text": text})
        }
        "herdr.attach" => {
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
            serde_json::to_value(info).map_err(|e| RpcError::internal(e.to_string()))?
        }
        "herdr.input" => {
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
            json!({"ok": true})
        }
        "herdr.resize" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct P {
                attachment_id: String,
                cols: u16,
                rows: u16,
            }
            let p: P = parse(params)?;
            d.herdr_live.resize(&conn.id, &p.attachment_id, p.cols, p.rows)?;
            json!({"ok": true})
        }
        "herdr.detach" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct P {
                attachment_id: String,
            }
            let p: P = parse(params)?;
            d.herdr_live.detach(&conn.id, &p.attachment_id)?;
            json!({"ok": true})
        }
        "herdr.configure" => {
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
            json!({"herdr": d.herdr.status()})
        }
        "claude.sessions" | "claude.read" => {
            #[derive(Deserialize, Default)]
            #[serde(rename_all = "camelCase")]
            struct P {
                limit: Option<u32>,
                session_id: Option<String>,
            }
            let p: P = parse(params)?;
            let root = crate::claude_history::projects_dir(&d.daemon_env)
                .ok_or_else(|| RpcError::invalid_state(ErrorReason::ClaudeUnavailable, "The Claude Code directory (~/.claude) was not found"))?;
            let list = method == "claude.sessions";
            let out = tokio::task::spawn_blocking(move || {
                if list {
                    let limit = p
                        .limit
                        .map_or(crate::claude_history::MAX_LISTED, |l| usize::try_from(l).unwrap_or(usize::MAX).clamp(1, crate::claude_history::MAX_LISTED));
                    Ok(json!({"sessions": crate::claude_history::list(&root, limit)}))
                } else {
                    crate::claude_history::read(&root, p.session_id.as_deref().unwrap_or("")).map(|t| json!({"transcript": t}))
                }
            })
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?;
            out.map_err(|e| RpcError::invalid_state(ErrorReason::ClaudeUnavailable, e))?
        }
        // PLQ-571 (§10.7): one tool-less model turn on this device's login
        "judge.run" => {
            let p: crate::judge::JudgeParams = parse(params)?;
            serde_json::to_value(crate::judge::run(d, p).await?).map_err(|e| RpcError::internal(e.to_string()))?
        }
        "review.git" => {
            // PLQ-572 (§10.8): a result review's git operation in a directory inside the workspace roots
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
            let dir = crate::isolation::confine(&d.workspace_roots(), &cwd)?;
            if !crate::review_git::is_repository(&dir) {
                return Err(RpcError::invalid_params_reason(ErrorReason::InvalidCwd, "The directory is not a git repository"));
            }
            let op: crate::review_git::ReviewOp = parse(params)?;
            let result = crate::review_git::execute(&dir, op).await.map_err(RpcError::internal)?;
            serde_json::to_value(result).map_err(|e| RpcError::internal(e.to_string()))?
        }
        other => return Err(RpcError::method_not_found(other)),
    };
    Ok(Some(v))
}

/// `data` / `dataBase64` / `keys` of `terminal.input` and `herdr.input` → bytes.
fn input_bytes(data: Option<String>, data_base64: Option<String>, keys: Option<Vec<String>>) -> RpcResult<Vec<u8>> {
    let mut bytes = Vec::new();
    if let Some(s) = data {
        bytes.extend(s.into_bytes());
    }
    if let Some(b) = data_base64 {
        bytes.extend(base64::engine::general_purpose::STANDARD.decode(b.trim()).map_err(|_| RpcError::invalid_params("Invalid dataBase64"))?);
    }
    for k in keys.unwrap_or_default() {
        let b = key_bytes(&k).ok_or_else(|| RpcError::invalid_params(format!("Unknown key {k}")))?;
        bytes.extend_from_slice(b);
    }
    Ok(bytes)
}

/// A live herdr attachment → `terminal.output` / `session.detached` notifications on the
/// connection that opened it (the same shapes as Hive5 terminals, §7). A connection that cannot
/// keep up is detached (`slow`); size changes are not sent (the attach result has the size).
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

/// Methods of the public table (OpenRPC must list exactly these).
pub const METHODS: &[&str] = &[
    "server.hello",
    "server.status",
    "server.stop",
    "rpc.discover",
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
    "terminal.input",
    "terminal.resize",
    "events.subscribe",
    "events.unsubscribe",
    "runner.status",
    "runner.configure",
    "runner.disable",
    "providers.report",
    "herdr.status",
    "herdr.sessions",
    "herdr.read",
    "herdr.attach",
    "herdr.input",
    "herdr.resize",
    "herdr.detach",
    "herdr.configure",
    "claude.sessions",
    "claude.read",
    "judge.run",
    "review.git",
];
