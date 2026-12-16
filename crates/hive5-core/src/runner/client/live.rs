use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

use super::{Runner, LIVE_OWNER};

impl Runner {
    pub(super) fn on_live(&self, t: &str, v: &Value) {
        use crate::herdr_live::{LiveEvent, LiveMode};
        let attach_id = v.get("attachId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.local_live || attach_id.is_empty() || attach_id.len() > 100 {
            return;
        }
        let local = self.live.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&attach_id).cloned();
        let hub = self.d.herdr_live.clone();
        match t {
            "local.attach" => {
                if local.is_some() {
                    return;
                }
                let session_id = v.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
                let orca = session_id.starts_with("orca:");
                if orca && !self.local_orca_live {
                    return;
                }
                let mode = match v.get("mode").and_then(Value::as_str) {
                    Some("control") => LiveMode::Control,
                    _ => LiveMode::Observe,
                };
                let size = |k: &str, d: u16| v.get(k).and_then(Value::as_u64).and_then(|n| u16::try_from(n).ok()).unwrap_or(d);
                let req = crate::herdr_live::LiveRequest {
                    mode,
                    cols: size("cols", 120),
                    rows: size("rows", 32),
                    keep_size: v.get("keepSize").and_then(Value::as_bool).unwrap_or(false),
                };
                let (d, tx, map, rex) = (self.d.clone(), self.ws_tx.clone(), self.live.clone(), self.local_rex);
                tokio::spawn(async move {
                    let send = |m: Value| {
                        if let Some(tx) = &tx {
                            let _ = tx.send(Message::Text(m.to_string().into()));
                        }
                    };
                    let opened = if session_id.starts_with("rex:") {
                        if !rex {
                            return send(
                                json!({"t": "local.attach.result", "attachId": attach_id, "error": "This server does not relay Rex sessions", "reason": "invalid_params"}),
                            );
                        }
                        let env = crate::workspace::rex::RexEnv::from_process(d.cfg.rex_path.as_deref()).untrusted(d.untrusted_bin_roots());
                        crate::workspace::rex::attach_live(&d.rex, &d.herdr_live, &env, &session_id, req, LIVE_OWNER).await
                    } else if orca {
                        let env = crate::workspace::orca::OrcaEnv::from_process(d.cfg.orca_path.as_deref()).untrusted(d.untrusted_bin_roots());
                        crate::workspace::orca_live::attach(&d.herdr_live, &d.orca, &env, &session_id, req.mode, LIVE_OWNER).await
                    } else {
                        let env = crate::herdr::HerdrEnv::from_process();
                        d.herdr_live.attach(&d.herdr, &env, &session_id, req, LIVE_OWNER).await
                    };
                    let (info, mut rx) = match opened {
                        Ok(x) => x,
                        Err(e) => return send(json!({"t": "local.attach.result", "attachId": attach_id, "error": e.message, "reason": e.reason})),
                    };
                    map.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(attach_id.clone(), info.attachment_id.clone());
                    send(
                        json!({"t": "local.attach.result", "attachId": attach_id, "flavor": info.flavor, "cols": info.cols, "rows": info.rows, "resizable": info.resizable}),
                    );
                    let resized = |cols: u16, rows: u16| json!({"t": "local.resized", "attachId": attach_id, "cols": cols, "rows": rows});
                    let mut seq: u64 = 0;
                    let reason = loop {
                        let Some(ev) = rx.recv().await else { break None };
                        match ev {
                            LiveEvent::Output(mut data) => {
                                let mut end = None;
                                while data.len() < 64 * 1024 {
                                    match rx.try_recv() {
                                        Ok(LiveEvent::Output(more)) => data.extend(more),
                                        Ok(LiveEvent::Resized { cols, rows }) => send(resized(cols, rows)),
                                        Ok(LiveEvent::Ended(r)) => {
                                            end = Some(r);
                                            break;
                                        }
                                        Err(_) => break,
                                    }
                                }
                                seq += 1;
                                send(
                                    json!({"t": "local.output", "attachId": attach_id, "seq": seq, "dataBase64": base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &data)}),
                                );
                                if end.is_some() {
                                    break end;
                                }
                            }
                            LiveEvent::Resized { cols, rows } => send(resized(cols, rows)),
                            LiveEvent::Ended(r) => break Some(r),
                        }
                    };
                    map.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&attach_id);
                    if let Some(r) = reason {
                        send(json!({"t": "local.detached", "attachId": attach_id, "reason": r}));
                    }
                });
            }
            "local.input" => {
                let gone = json!({"t": "local.detached", "attachId": attach_id, "reason": "removed"});
                let Some(local) = local else { return self.send(&gone) };
                let data = v.get("data").and_then(Value::as_str).unwrap_or("");
                if let Err(e) = hub.input(LIVE_OWNER, &local, data.as_bytes().to_vec()) {
                    if e.reason == crate::error::ErrorReason::AttachmentNotFound {
                        return self.send(&gone);
                    }
                    self.send(&json!({"t": "local.input.rejected", "attachId": attach_id, "error": e.message, "reason": e.reason}));
                }
            }
            "local.resize" => {
                let Some(local) = local else { return };
                let size = |k: &str| v.get(k).and_then(Value::as_u64).and_then(|n| u16::try_from(n).ok());
                if let (Some(c), Some(r)) = (size("cols"), size("rows")) {
                    let _ = hub.resize(LIVE_OWNER, &local, c, r);
                }
            }
            _ => {
                if let Some(local) = local {
                    self.live.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&attach_id);
                    let _ = hub.detach(LIVE_OWNER, &local);
                }
            }
        }
    }
}
