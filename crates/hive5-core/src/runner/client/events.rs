use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::time::Instant;

use super::Runner;
use crate::daemon::ApproveParams;
use crate::types::CoreEvent;

const TEXT_COALESCE: Duration = Duration::from_millis(50);

impl Runner {
    fn emit_run(&mut self, run_id: &str, mut msg: Value) -> Option<u64> {
        let v2 = self.protocol >= 2;
        let run = self.runs.runs.get_mut(run_id)?;
        let mut seq = None;
        if v2 {
            run.seq += 1;
            msg["seq"] = json!(run.seq);
            seq = Some(run.seq);
            if let Err(e) = self.outbox.append(run_id, &msg) {
                tracing::warn!(error = %e, run = run_id, "outbox append failed");
            }
            self.dirty = true;
            if self.is_replaying(run_id) {
                return seq;
            }
        }
        self.send(&msg);
        seq
    }

    fn run_of(&self, ev: &CoreEvent) -> Option<String> {
        let sid = ev.session_id.as_deref()?;
        let s = self.d.get(sid).ok()?;
        let (run_id, alive) = {
            let st = s.lock();
            (st.info.labels.get("hive.runId").cloned()?, st.info.lifecycle != crate::types::Lifecycle::Exited)
        };
        if alive && !self.runs.runs.contains_key(&run_id) && !self.starting.contains_key(&run_id) && !self.registry.is_starting(&run_id) {
            if let Some(stone) = self.registry.tombstone_of(&run_id) {
                tracing::info!(run = %run_id, session = %sid, "runner: stopping a session of an abandoned run");
                self.kill_in_background(sid.to_string(), stone.private, stone.project_path.as_deref());
                return None;
            }
        }
        self.runs.runs.get(&run_id).filter(|r| !r.finished).map(|_| run_id)
    }

    pub(super) fn on_event(&mut self, ev: &Arc<CoreEvent>) {
        if ev.seq > self.runs.cursor {
            self.runs.cursor = ev.seq;
            self.lazy_dirty = true;
        }
        let Some(run_id) = self.run_of(ev) else { return };
        if let Some(held) = self.starting.get_mut(&run_id) {
            held.push(ev.clone());
            return;
        }
        if let Some(r) = self.runs.runs.get_mut(&run_id) {
            if r.session_id.is_none() {
                r.session_id.clone_from(&ev.session_id);
                self.dirty = true;
            }
        }
        match ev.kind.as_str() {
            "agent.event" => {
                let event = ev.data.get("event").cloned().unwrap_or(Value::Null);
                if event.get("type").and_then(Value::as_str) == Some("text_delta") {
                    let text = event.get("text").and_then(Value::as_str).unwrap_or("");
                    let entry = self.pending_text.entry(run_id).or_insert_with(|| (String::new(), Instant::now() + TEXT_COALESCE));
                    entry.0.push_str(text);
                    return;
                }
                self.flush_text(&run_id);
                self.emit_run(&run_id, json!({"t": "run.event", "runId": run_id, "event": event}));
            }
            "approval.requested" => {
                self.flush_text(&run_id);
                let a = ev.data.get("approval").cloned().unwrap_or(Value::Null);
                let request_id = a.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
                if self.protocol >= 2 {
                    let mut msg = json!({
                        "t": "run.approval.request", "runId": run_id, "requestId": request_id,
                        "tool": a.get("tool").cloned().unwrap_or_else(|| json!("")), "input": a.get("input").cloned().unwrap_or(json!({})),
                        "title": a.get("title").cloned().unwrap_or_else(|| json!("Approval request")),
                    });
                    if let Some(detail) = a.get("detail").and_then(Value::as_str) {
                        msg["detail"] = json!(crate::util::truncate_chars(detail, 20_000));
                    }
                    self.emit_run(&run_id, msg);
                } else if let Some(sid) = ev.session_id.clone() {
                    let _ = self.d.approve(&ApproveParams {
                        session_id: sid,
                        request_id,
                        decision: "deny".into(),
                        message: Some("The server does not support approvals from the device".into()),
                        updated_input: None,
                        decided_by: Some("hive5-core-runner".into()),
                    });
                }
            }
            "agent.turn.finished" => {
                self.flush_text(&run_id);
                let status = ev.data.get("status").and_then(Value::as_str).unwrap_or("failed");
                let interrupted = status == "interrupted";
                if interrupted && self.runs.runs.get(&run_id).is_some_and(|r| r.recovery) {
                    return;
                }
                let status = match status {
                    "succeeded" => "succeeded",
                    "cancelled" => "cancelled",
                    _ => "failed",
                };
                let mut msg = json!({
                    "t": "run.done", "runId": run_id, "status": status,
                    "result": ev.data.get("result").cloned().unwrap_or(Value::Null),
                    "error": ev.data.get("error").cloned().unwrap_or(Value::Null),
                    "providerSessionId": ev.data.get("claudeSessionId").cloned().unwrap_or(Value::Null),
                    "usage": ev.data.get("usage").cloned().unwrap_or(Value::Null),
                });
                if interrupted {
                    msg["reason"] = json!("restart");
                }
                self.finish_run(&run_id, msg, ev.session_id.clone());
            }
            "session.exited" => {
                self.flush_text(&run_id);
                let msg = json!({"t": "run.done", "runId": run_id, "status": "failed", "result": null, "error": "The agent session ended before the end of the run", "providerSessionId": null, "usage": null});
                self.finish_run(&run_id, msg, None);
            }
            _ => {}
        }
    }

    fn finish_run(&mut self, run_id: &str, msg: Value, kill_session: Option<String>) {
        let seq = self.emit_run(run_id, msg);
        let v2 = self.protocol >= 2;
        if let Some(r) = self.runs.runs.get_mut(run_id) {
            r.finished = true;
            r.done_seq = seq;
        }
        if !v2 {
            self.runs.runs.remove(run_id);
            self.outbox.remove(run_id);
        }
        self.dirty = true;
        self.update_active();
        self.cleanup_run(run_id, kill_session, true);
    }

    fn flush_text(&mut self, run_id: &str) {
        if let Some((text, _)) = self.pending_text.remove(run_id) {
            if !text.is_empty() {
                self.emit_run(run_id, json!({"t": "run.event", "runId": run_id, "event": {"type": "text_delta", "text": text}}));
            }
        }
    }

    pub(super) fn flush_due_text(&mut self) {
        let now = Instant::now();
        let due: Vec<String> = self.pending_text.iter().filter(|(_, (_, at))| *at <= now).map(|(k, _)| k.clone()).collect();
        for id in due {
            self.flush_text(&id);
        }
    }

    pub(super) fn flush_all_text(&mut self) {
        let ids: Vec<String> = self.pending_text.keys().cloned().collect();
        for id in ids {
            self.flush_text(&id);
        }
    }
}
