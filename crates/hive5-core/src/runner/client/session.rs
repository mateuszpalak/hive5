use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;

use super::{close_outcome, sleep_opt, Outcome, Runner, StartDone, Ws, KEPT_SWEEP_EVERY, LIVE_OWNER};
use crate::protocol::{ServerContract, SERVER_CONTRACT_REVISION};
use crate::runner::{RUNNER_PROTOCOL, RUNNER_PROTOCOL_MIN};
use crate::types::{CoreEvent, RunnerState, VERSION};

const PING_EVERY: Duration = Duration::from_secs(25);
const HELLO_TIMEOUT: Duration = Duration::from_secs(15);

const SERVER_TOO_OLD: &str = "The Hive5 server is too old for this app; update the Hive5 server";

fn server_protocol(hello: &Value) -> u32 {
    hello.get("protocol").and_then(Value::as_u64).map_or(1, |p| u32::try_from(p).unwrap_or(u32::MAX))
}

fn log_server_contract(hello: &Value) {
    match crate::protocol::server_contract(hello) {
        ServerContract::Same { capabilities } => {
            tracing::info!(revision = SERVER_CONTRACT_REVISION, capabilities = capabilities.len(), "Hive5 server contract matches");
        }
        ServerContract::Different { server, capabilities } => tracing::warn!(
            server_revision = server,
            expected_revision = SERVER_CONTRACT_REVISION,
            capabilities = ?capabilities,
            "Hive5 server speaks another contract revision; the runner keeps working with the negotiated runner protocol (update Hive5 Core or the server)"
        ),
        ServerContract::Unknown => tracing::info!("Hive5 server announces no contract revision (built before PLQ-421)"),
    }
}

impl Runner {
    pub(super) async fn session(
        &mut self,
        ws: Ws,
        bus_rx: &mut mpsc::UnboundedReceiver<Arc<CoreEvent>>,
        start_rx: &mut mpsc::UnboundedReceiver<StartDone>,
        stop: &mut watch::Receiver<bool>,
    ) -> Outcome {
        let (sink, mut stream) = ws.split();
        let (tx, writer) = super::ws_queue::spawn_writer(sink, super::ws_queue::WS_QUEUE_CAP);
        let overflow = tx.overflow();
        let greeting = tokio::time::timeout(HELLO_TIMEOUT, async {
            while let Some(m) = stream.next().await {
                match m {
                    Ok(Message::Text(t)) => {
                        if let Ok(v) = serde_json::from_str::<Value>(&t) {
                            if v.get("t").and_then(Value::as_str) == Some("hello") {
                                return Ok(v);
                            }
                        }
                    }
                    Ok(Message::Close(f)) => return Err(f.map(|f| (u16::from(f.code), f.reason.to_string()))),
                    Ok(_) => {}
                    Err(_) => return Err(None),
                }
            }
            Err(None)
        });
        let hello = tokio::select! {
            h = greeting => h,
            _ = stop.changed() => Ok(Err(None)),
        };
        let hello = match hello {
            Ok(Ok(v)) => v,
            Ok(Err(Some((code, reason)))) => {
                writer.abort();
                return close_outcome(code, &reason);
            }
            _ => {
                writer.abort();
                return Outcome::Reconnect(Some("The server did not say hello".into()));
            }
        };
        if server_protocol(&hello) < RUNNER_PROTOCOL_MIN {
            writer.abort();
            return Outcome::RetrySlowly(Some(SERVER_TOO_OLD.into()));
        }
        self.apply_hello(&hello);
        self.ws_tx = Some(tx.clone());
        let (replay_tx, mut replay_rx) = mpsc::unbounded_channel();
        self.replay_tx = Some(replay_tx);
        let mine = self.runner_hello();
        self.send(&mine);
        self.finish_failed_starts();
        self.shared.set_state(RunnerState::Online, None);
        self.self_update.confirm_online();
        let mut herdr_rx = self.d.herdr.subscribe();
        herdr_rx.mark_unchanged();
        let mut orca_rx = self.d.orca.subscribe();
        orca_rx.mark_unchanged();
        let mut rex_rx = self.d.rex.subscribe();
        rex_rx.mark_unchanged();
        self.send_all_local_sessions();
        let mut ping = tokio::time::interval(PING_EVERY);
        ping.tick().await;
        let mut providers = tokio::time::interval(crate::provider_status::REPORT_EVERY);
        let mut limits = tokio::time::interval(crate::provider_limits::REPORT_EVERY);
        let mut metrics = tokio::time::interval_at(tokio::time::Instant::now() + crate::host_metrics::FIRST_REPORT_AFTER, crate::host_metrics::REPORT_EVERY);
        let mut host = crate::host_metrics::Sampler::new();
        let mut sweep = tokio::time::interval(KEPT_SWEEP_EVERY);
        let mut update = tokio::time::interval(crate::runner::self_update::CHECK_EVERY);
        let shared = self.shared.clone();
        let outcome = loop {
            let flush_at = self.pending_text.values().map(|(_, at)| *at).min();
            tokio::select! {
                m = stream.next() => match m {
                    Some(Ok(Message::Text(t))) => {
                        if let Ok(v) = serde_json::from_str::<Value>(&t) {
                            self.on_server(&v);
                        }
                    }
                    Some(Ok(Message::Close(f))) => {
                        break match f {
                            Some(f) => close_outcome(u16::from(f.code), &f.reason),
                            None => Outcome::Reconnect(None),
                        };
                    }
                    Some(Ok(_)) => {}
                    Some(Err(e)) => break Outcome::Reconnect(Some(format!("Connection lost: {e}"))),
                    None => break Outcome::Reconnect(None),
                },
                Some(ev) = bus_rx.recv() => self.on_event(&ev),
                Some(done) = start_rx.recv() => self.on_start_done(done),
                Some(done) = replay_rx.recv() => self.on_replay_done(done),
                () = sleep_opt(flush_at) => self.flush_due_text(),
                _ = ping.tick() => self.send(&json!({"t": "ping"})),
                _ = sweep.tick() => self.sweep_kept(),
                _ = update.tick(), if self.server_updates => self.report_update(),
                _ = providers.tick(), if self.provider_status => self.report_providers(),
                () = shared.report_providers.notified(), if self.provider_status => self.report_providers(),
                _ = limits.tick(), if self.provider_limits => self.report_limits(),
                () = shared.report_limits.notified(), if self.provider_limits => self.report_limits(),
                _ = metrics.tick(), if self.host_metrics => if let Some(m) = host.message() { self.send(&m) },
                Ok(()) = herdr_rx.changed() => self.send_local_sessions(),
                Ok(()) = orca_rx.changed() => self.send_orca_sessions(),
                Ok(()) = rex_rx.changed() => self.send_rex_sessions(),
                () = overflow.notified() => break Outcome::Reconnect(Some("The server does not take messages fast enough".into())),
                _ = stop.changed() => {
                    if super::stopping(stop) {
                        let _ = tx.send(Message::Close(None));
                        break Outcome::Stop(RunnerState::Disabled, None);
                    }
                }
            }
            self.save_if_dirty();
        };
        self.ws_tx = None;
        self.stop_replays();
        self.logins.cancel_all();
        self.previews.close_all();
        self.d.herdr_live.close_owner(LIVE_OWNER);
        self.live.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clear();
        drop(tx);
        let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
        outcome
    }

    fn apply_hello(&mut self, hello: &Value) {
        log_server_contract(hello);
        let server_has = |name: &str| hello.get("features").and_then(Value::as_array).is_some_and(|f| f.iter().any(|x| x == name));
        self.local_sessions = server_has("local_sessions");
        self.claude_sessions = server_has("claude_sessions");
        self.local_live = server_has("local_sessions") && server_has("local_sessions_live");
        self.local_orca = server_has("local_sessions") && server_has("local_sessions_orca");
        self.local_rex = server_has("local_sessions") && server_has("local_sessions_rex");
        self.local_orca_live = self.local_live && self.local_orca && server_has("local_sessions_orca_live");
        self.orca_handoff = server_has("orca_handoff");
        self.result_snapshots = server_has("result_snapshots");
        self.provider_status = server_has("provider_status");
        self.provider_limits = server_has("provider_limits");
        self.host_metrics = server_has("host_metrics");
        self.server_updates = server_has(crate::runner::self_update::FEATURE);
        self.provider_login = server_has("provider_login");
        self.resume_window = server_has("resume_window");
        self.private_retention = server_has("private_retention");
        if let Some(id) = hello.get("deviceId").and_then(Value::as_str) {
            self.shared.set_device(id);
            if self.cfg.device_id.as_deref() != Some(id) {
                self.cfg.device_id = Some(id.to_string());
                let _ = self.cfg.save(&self.d.paths);
            }
        }
    }

    fn runner_hello(&self) -> Value {
        let mut mine = json!({"t": "hello", "protocol": RUNNER_PROTOCOL, "runnerVersion": VERSION, "os": crate::runner::pairing::os_name()});
        let active: Vec<Value> = self.runs.runs.values().map(|r| json!({"runId": r.run_id, "lastSeq": r.seq, "finished": r.finished})).collect();
        mine["features"] = json!([
            "seq",
            "resume",
            "approvals",
            "steer",
            "attachments",
            "mcp",
            "local_sessions",
            "claude_sessions",
            "local_sessions_live",
            "repo_paths",
            "local_sessions_orca",
            "egress_proxy",
            "local_sessions_rex",
            "local_sessions_orca_live",
            "sandbox_settings",
            "egress_mcp",
            "orca_handoff",
            "judge",
            "result_snapshots",
            "provider_status",
            "provider_limits",
            "provider_login",
            "resume_window",
            "private_retention",
            "allowed_tools",
            "max_runs_config",
            "review_parent",
            "host_metrics",
            "run_skills",
            "environments",
            "browser",
            "browser_recording",
            "preview",
            "command_checks"
        ]);
        if let Some(features) = mine["features"].as_array_mut().filter(|_| self.self_update.supported()) {
            features.push(json!(crate::runner::self_update::FEATURE));
        }
        let sb = crate::runner::sandbox::status(self.d.cfg.isolation.sandbox, &self.d.caps);
        mine["sandbox"] = json!({"kind": sb.kind, "reason": sb.reason});
        mine["activeRuns"] = json!(active);
        mine["maxConcurrentRuns"] = json!(self.cfg.max_runs());
        mine
    }

    fn report_providers(&self) {
        let (d, tx) = (self.d.clone(), self.ws_tx.clone());
        tokio::spawn(async move {
            if let (Some(msg), Some(tx)) = (crate::provider_status::report(&d).await, tx) {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    pub(super) fn report_update(&mut self) {
        let active = self.active_runs();
        if let Some(message) = self.self_update.tick(active) {
            self.send(&message);
        }
    }

    fn report_limits(&self) {
        let (d, tx) = (self.d.clone(), self.ws_tx.clone());
        tokio::spawn(async move {
            if let (Some(msg), Some(tx)) = (crate::provider_limits::report(&d).await, tx) {
                let _ = tx.send(Message::Text(msg.to_string().into()));
            }
        });
    }

    fn send_all_local_sessions(&self) {
        self.send_local_sessions();
        self.send_orca_sessions();
        self.send_rex_sessions();
    }

    fn send_local_sessions(&self) {
        if !self.local_sessions {
            return;
        }
        let snap = self.d.herdr.snapshot();
        self.send(&json!({"t": "local.sessions", "source": crate::herdr::ID, "available": snap.available, "sessions": snap.sessions, "error": snap.error}));
    }

    fn send_orca_sessions(&self) {
        if !self.local_orca {
            return;
        }
        let snap = self.d.orca.snapshot();
        let version = self.d.orca.version();
        self.send(&json!({"t": "local.sessions", "source": crate::workspace::orca::ID, "available": snap.available, "sessions": snap.sessions, "error": snap.error, "version": version}));
    }

    fn send_rex_sessions(&self) {
        if !self.local_rex {
            return;
        }
        let snap = self.d.rex.snapshot();
        let version = self.d.rex.version();
        self.send(&json!({"t": "local.sessions", "source": crate::workspace::rex::ID, "available": snap.available, "sessions": snap.sessions, "error": snap.error, "version": version}));
    }
}
