use std::path::PathBuf;

use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

use super::control::Control;
use super::{Job, Runner};
use crate::daemon::ApproveParams;
use crate::error::{ErrorReason, RpcError};
use crate::runner::RunnerConfig;

fn device_settings_for(msg: &Value, tool: &str) -> Option<crate::workspace::IntegrationSettings> {
    let parse = |v: &Value| serde_json::from_value::<crate::workspace::IntegrationSettings>(v.clone()).ok();
    msg.get("integrations").and_then(|i| i.get(tool)).and_then(parse).or_else(|| msg.get(tool).and_then(parse))
}

impl Runner {
    pub(super) fn on_server(&mut self, v: &Value) {
        let t = v.get("t").and_then(Value::as_str).unwrap_or("");
        let run_id = v.get("runId").and_then(Value::as_str).unwrap_or("").to_string();
        let session_of = |r: &Self| r.runs.runs.get(&run_id).and_then(|x| x.session_id.clone());
        match t {
            "run.start" => match serde_json::from_value::<Job>(v.get("job").cloned().unwrap_or(Value::Null)) {
                Ok(job) => self.start_job(job),
                Err(e) => {
                    let rid = v.pointer("/job/runId").and_then(Value::as_str).unwrap_or("");
                    if !rid.is_empty() {
                        self.send(&json!({"t": "run.rejected", "runId": rid, "code": "invalid_job", "message": format!("Invalid job: {e}")}));
                    }
                }
            },
            "run.steer" => {
                if let Some(session_id) = session_of(self) {
                    let text = v.get("text").and_then(Value::as_str).unwrap_or("").to_string();
                    let _ = self.controls.send(Control::Steer { run_id: run_id.clone(), session_id, text });
                }
            }
            "runner.update" => {
                if v.get("cancel").and_then(Value::as_bool) == Some(true) {
                    self.self_update.cancel();
                } else {
                    self.self_update.want();
                }
                self.report_update();
            }
            "run.release" => self.release_kept(&run_id),
            "run.interrupt" => {
                if let Some(session_id) = session_of(self) {
                    let reason = v.get("reason").and_then(Value::as_str).map(str::to_string);
                    let _ = self.controls.send(Control::Interrupt { session_id, reason });
                }
            }
            "run.approval.decision" => {
                if let Some(sid) = session_of(self) {
                    let r = self.d.approve(&ApproveParams {
                        session_id: sid,
                        request_id: v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string(),
                        decision: if v.get("decision").and_then(Value::as_str) == Some("allow") { "allow".into() } else { "deny".into() },
                        message: v.get("message").and_then(Value::as_str).map(str::to_string),
                        updated_input: None,
                        decided_by: Some("hive-server".into()),
                    });
                    if let Err(e) = r {
                        tracing::debug!(error = %e, "approval decision ignored");
                    }
                }
            }
            "run.ack" => {
                let seq = v.get("seq").and_then(Value::as_u64).unwrap_or(0);
                let forget = if let Some(r) = self.runs.runs.get_mut(&run_id) {
                    if seq > r.acked {
                        r.acked = seq;
                        if let Err(e) = self.outbox.ack(&run_id, seq) {
                            tracing::debug!(error = %e, run = %run_id, "outbox compaction failed");
                        }
                        self.lazy_dirty = true;
                    }
                    r.finished && r.done_seq.is_some_and(|d| r.acked >= d)
                } else {
                    false
                };
                if forget {
                    self.runs.runs.remove(&run_id);
                    self.outbox.remove(&run_id);
                    self.dirty = true;
                    self.update_active();
                }
            }
            "run.resume" => {
                let action = v.get("action").and_then(Value::as_str).unwrap_or("abandon");
                let last = v.get("lastSeq").and_then(Value::as_u64).unwrap_or(0);
                if action == "resume" {
                    if let Some(r) = self.runs.runs.get_mut(&run_id) {
                        if r.resume_from(last) {
                            self.dirty = true;
                        }
                        if last > r.acked {
                            r.acked = last;
                            if let Err(e) = self.outbox.ack(&run_id, last) {
                                tracing::debug!(error = %e, run = %run_id, "outbox compaction failed");
                            }
                            self.lazy_dirty = true;
                        }
                    }
                    self.start_replay(&run_id, last);
                } else {
                    self.abandon(&run_id);
                }
            }
            "device.settings" => self.on_device_settings(v),
            "local.read" => self.on_local_read(v),
            "claude.list" | "claude.read" => self.on_claude_request(t, v),
            "config.max_runs" => self.on_max_runs(v),
            "judge.start" => self.on_judge(v),
            "provider.login.start" | "provider.login.complete" | "provider.login.cancel" => self.on_provider_login(t, v),
            "orca.handoff" => self.on_orca_handoff(v),
            "review.git" => self.on_review_git(v),
            "preview.open" | "preview.connect" | "preview.close" => self.on_preview(t, &run_id, v),
            "command.check" => self.on_command_check(v),
            "browser.check" => self.on_browser_check(run_id, v),
            "local.attach" | "local.input" | "local.resize" | "local.detach" => self.on_live(t, v),
            "error" => tracing::warn!(code = ?v.get("code"), message = ?v.get("message"), "runner: server error"),
            _ => {}
        }
    }

    fn on_max_runs(&mut self, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        let Some(wanted) = v.get("maxConcurrentRuns").and_then(Value::as_u64) else {
            self.send(&json!({"t": "config.max_runs.result", "requestId": request_id, "error": "maxConcurrentRuns must be a whole number"}));
            return;
        };
        let n = crate::runner::clamp_max_runs(wanted);
        let mut cfg = RunnerConfig::load(&self.d.paths);
        cfg.max_concurrent_runs = Some(n);
        if let Err(e) = cfg.save(&self.d.paths) {
            tracing::warn!(error = %e, "runner: saving the runs at once limit failed");
            self.send(&json!({"t": "config.max_runs.result", "requestId": request_id, "error": format!("Could not save runner.json: {e}")}));
            return;
        }
        self.cfg.max_concurrent_runs = Some(n);
        self.shared.set_max_runs(n);
        tracing::info!(max_concurrent_runs = n, "runner: the device owner changed the runs at once limit from Hive5");
        self.send(&json!({"t": "config.max_runs.result", "requestId": request_id, "maxConcurrentRuns": n}));
    }

    fn on_device_settings(&mut self, v: &Value) {
        if let Some(h) = device_settings_for(v, crate::herdr::ID) {
            let mut cfg = RunnerConfig::load(&self.d.paths);
            if cfg.herdr != h {
                cfg.herdr = h;
                if let Err(e) = cfg.save(&self.d.paths) {
                    tracing::warn!(error = %e, "runner: saving device settings failed");
                }
            }
            self.cfg.herdr = h;
            self.d.refresh_herdr_settings();
        }
        if let Some(o) = device_settings_for(v, crate::workspace::orca::ID).filter(|_| v.get("integrations").is_some()) {
            let mut cfg = RunnerConfig::load(&self.d.paths);
            if cfg.orca != o {
                cfg.orca = o;
                if let Err(e) = cfg.save(&self.d.paths) {
                    tracing::warn!(error = %e, "runner: saving device settings failed");
                }
            }
            self.cfg.orca = o;
            self.d.refresh_orca_settings();
        }
        if let Some(x) = device_settings_for(v, crate::workspace::rex::ID).filter(|_| v.get("integrations").is_some()) {
            let mut cfg = RunnerConfig::load(&self.d.paths);
            if cfg.rex != x {
                cfg.rex = x;
                if let Err(e) = cfg.save(&self.d.paths) {
                    tracing::warn!(error = %e, "runner: saving device settings failed");
                }
            }
            self.cfg.rex = x;
            self.d.refresh_rex_settings();
        }
    }

    fn on_local_read(&self, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        let session_id = v.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
        let lines = v.get("lines").and_then(Value::as_u64).map(|l| l.min(400) as u32);
        if request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let (d, tx) = (self.d.clone(), self.ws_tx.clone());
        tokio::spawn(async move {
            let read = if session_id.starts_with("orca:") {
                let env = crate::workspace::orca::OrcaEnv::from_process(d.cfg.orca_path.as_deref()).untrusted(d.untrusted_bin_roots());
                crate::workspace::orca::read(&d.orca, env, &session_id, lines).await
            } else if session_id.starts_with("rex:") {
                let env = crate::workspace::rex::RexEnv::from_process(d.cfg.rex_path.as_deref()).untrusted(d.untrusted_bin_roots());
                crate::workspace::rex::read(&d.rex, env, &session_id, lines).await
            } else {
                d.herdr.read(&crate::herdr::HerdrEnv::from_process(), &session_id, lines).await
            };
            let msg = match read {
                Ok(text) => json!({"t": "local.read.result", "requestId": request_id, "text": crate::util::truncate_chars(&text, 200_000)}),
                Err(e) => json!({"t": "local.read.result", "requestId": request_id, "error": e}),
            };
            if let Some(tx) = tx {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }
    fn on_orca_handoff(&self, v: &Value) {
        use crate::workspace::orca_handoff;
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.orca_handoff || request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let op = v.get("op").and_then(Value::as_str).unwrap_or("").to_string();
        let (d, tx, v) = (self.d.clone(), self.ws_tx.clone(), v.clone());
        tokio::spawn(async move {
            let env = crate::workspace::orca::OrcaEnv::from_process(d.cfg.orca_path.as_deref()).untrusted(d.untrusted_bin_roots());
            let answer = match env.locate() {
                None => Err(crate::workspace::orca::not_found_message()),
                Some(program) => match op.as_str() {
                    "options" => orca_handoff::options(&program).await,
                    "create" => match orca_handoff::CreateRequest::from_json(&v) {
                        Ok(req) => orca_handoff::create(&program, &req).await,
                        Err(e) => Err(e),
                    },
                    "status" => {
                        let worktree = v.get("worktreeId").and_then(Value::as_str).unwrap_or("");
                        orca_handoff::status(&program, worktree, v.get("paneKey").and_then(Value::as_str)).await
                    }
                    _ => Err("Unknown Orca handoff request".to_string()),
                },
            };
            let msg = match answer {
                Ok(result) => json!({"t": "orca.handoff.result", "requestId": request_id, "result": result}),
                Err(e) => json!({"t": "orca.handoff.result", "requestId": request_id, "error": crate::util::truncate_chars(&e, 2000)}),
            };
            if let Some(tx) = tx {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    fn on_judge(&self, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let params = serde_json::from_value::<crate::judge::JudgeParams>(v.clone());
        let (d, tx) = (self.d.clone(), self.ws_tx.clone());
        tokio::spawn(async move {
            let out = match params {
                Ok(p) => crate::judge::run(&d, p).await,
                Err(e) => Err(RpcError::invalid_params(format!("Invalid judge job: {e}"))),
            };
            let msg = match out {
                Ok(r) => {
                    json!({"t": "judge.result", "requestId": request_id, "text": r.text, "model": r.model, "truncated": r.truncated, "durationMs": r.duration_ms})
                }
                Err(e) => json!({"t": "judge.result", "requestId": request_id, "code": judge_code(&e), "error": crate::util::truncate_chars(&e.message, 2000)}),
            };
            if let Some(tx) = tx {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    fn on_provider_login(&self, t: &str, v: &Value) {
        use crate::provider_login::{done_error, valid_login_id, Code, LoginError};
        let login_id = v.get("loginId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.provider_login || !valid_login_id(&login_id) {
            return;
        }
        let Some(tx) = self.ws_tx.clone() else { return };
        let send = |tx: &super::ws_queue::WsTx, msg: Value| {
            let _ = tx.send(Message::Text(msg.to_string().into()));
        };
        match t {
            "provider.login.start" => {
                let provider = v.get("provider").and_then(Value::as_str).unwrap_or("claude").to_string();
                let (d, logins, report) = (self.d.clone(), self.logins.clone(), self.provider_status);
                tokio::spawn(async move {
                    let (d2, tx2, id2) = (d.clone(), tx.clone(), login_id.clone());
                    let on_done = move |outcome: crate::provider_login::Outcome| {
                        let msg = match &outcome {
                            Ok(()) => json!({"t": "provider.login.done", "loginId": id2, "ok": true}),
                            Err(e) => done_error(&id2, e),
                        };
                        let _ = tx2.send(Message::Text(msg.to_string().into()));
                        if outcome.is_ok() && report {
                            tokio::spawn(async move {
                                if let Some(msg) = crate::provider_status::report(&d2).await {
                                    let _ = tx2.send(Message::Text(msg.to_string().into()));
                                }
                            });
                        }
                    };
                    match logins.start(&d, &login_id, &provider, on_done).await {
                        Ok(s) => send(&tx, json!({"t": "provider.login.url", "loginId": login_id, "url": s.url, "expiresAt": s.expires_at})),
                        Err(e) => send(&tx, done_error(&login_id, &e)),
                    }
                });
            }
            "provider.login.complete" => {
                let code = v.get("code").and_then(Value::as_str).unwrap_or("");
                if let Err(e) = self.logins.complete(&login_id, code) {
                    if e.code != Code::NotWaiting {
                        self.logins.cancel(&login_id);
                    }
                    send(&tx, done_error(&login_id, &e));
                }
            }
            _ => {
                if !self.logins.cancel(&login_id) {
                    send(&tx, done_error(&login_id, &LoginError { code: Code::NotWaiting, message: "No login with this id is running".into() }));
                }
            }
        }
    }

    fn on_review_git(&self, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.result_snapshots || request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let cwd = v.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
        let mapped = mapped_folders(&self.d.paths);
        let (tx, v, scratch) = (self.ws_tx.clone(), v.clone(), self.d.paths.review_scratch());
        tokio::spawn(async move {
            let answer = match review_cwd(&cwd, &mapped) {
                None => Err("The directory is not a repository mapped on this device".to_string()),
                Some(dir) => match serde_json::from_value::<crate::review_git::ReviewOp>(v) {
                    Ok(op) => crate::review_git::execute(&dir, op, &scratch).await,
                    Err(e) => Err(format!("Invalid review request: {}", crate::util::truncate_chars(&e.to_string(), 200))),
                },
            };
            let msg = match answer {
                Ok(result) => json!({"t": "review.git.result", "requestId": request_id, "result": result}),
                Err(e) => json!({"t": "review.git.result", "requestId": request_id, "error": crate::util::truncate_chars(&e, 2000)}),
            };
            if let Some(tx) = tx {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    fn on_claude_request(&self, t: &str, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if !self.claude_sessions || request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let root = crate::claude_history::projects_dir(&self.d.daemon_env);
        let list = t == "claude.list";
        let limit = v
            .get("limit")
            .and_then(Value::as_u64)
            .map_or(crate::claude_history::MAX_LISTED, |l| usize::try_from(l).unwrap_or(usize::MAX).clamp(1, crate::claude_history::MAX_LISTED));
        let session_id = v.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
        let tx = self.ws_tx.clone();
        tokio::spawn(async move {
            let answer = tokio::task::spawn_blocking(move || {
                let Some(root) = root else {
                    return Err("The Claude Code directory (~/.claude) was not found on the device".to_string());
                };
                if list {
                    Ok(json!({"sessions": crate::claude_history::list(&root, limit)}))
                } else {
                    crate::claude_history::read(&root, &session_id).map(|t| json!({"transcript": t}))
                }
            })
            .await
            .unwrap_or_else(|e| Err(format!("Reading Claude Code conversations failed: {e}")));
            let mut msg = match answer {
                Ok(v) => v,
                Err(e) => json!({"error": e}),
            };
            msg["t"] = json!(if list { "claude.list.result" } else { "claude.read.result" });
            msg["requestId"] = json!(request_id);
            if let Some(tx) = tx {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }
}

fn judge_code(e: &RpcError) -> &'static str {
    match e.reason {
        ErrorReason::InvalidProvider => "unsupported",
        ErrorReason::InvalidParams => "invalid",
        ErrorReason::MaxSessions => "busy",
        ErrorReason::Timeout => "timeout",
        ErrorReason::ClaudeNotFound | ErrorReason::IsolationRequired => "unavailable",
        _ => "failed",
    }
}

pub(super) fn mapped_folders(paths: &crate::paths::Paths) -> Vec<String> {
    let cfg = RunnerConfig::load(paths);
    cfg.projects.values().chain(cfg.repos.values()).cloned().collect()
}

pub(super) fn review_cwd(cwd: &str, mapped: &[String]) -> Option<PathBuf> {
    let want = crate::review_git::canonical(cwd)?;
    mapped.iter().filter_map(|m| crate::review_git::canonical(m)).find(|m| *m == want)
}

#[cfg(test)]
mod tests {
    use super::device_settings_for;
    use crate::workspace::IntegrationSettings;
    use serde_json::json;

    #[test]
    fn device_settings_prefer_integrations_and_fall_back_to_the_old_field() {
        let on = |export, import| Some(IntegrationSettings { export, import });
        let both = json!({"herdr": {"export": true, "import": true}, "integrations": {"herdr": {"export": false, "import": true}}});
        assert_eq!(device_settings_for(&both, "herdr"), on(false, true));
        assert_eq!(device_settings_for(&json!({"herdr": {"export": true, "import": false}}), "herdr"), on(true, false));
        assert_eq!(device_settings_for(&json!({"integrations": {"herdr": {"import": true}}}), "herdr"), on(false, true));
        assert_eq!(device_settings_for(&json!({"integrations": {}}), "herdr"), None);
        assert_eq!(device_settings_for(&both, "orca"), None);
    }
}
