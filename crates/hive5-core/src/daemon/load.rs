use std::path::Path;
use std::sync::Arc;

use serde_json::json;

use super::{read_session_events, remember_decided, Daemon};
use crate::agent;
use crate::isolation;
use crate::session::{self, PrivateState, Session, SessionFile};
use crate::store;
use crate::types::{CoreApproval, CoreSession, Lifecycle, SessionKind, SessionStatus};
use crate::util::now_iso;

fn status_name(s: SessionStatus) -> &'static str {
    s.as_str()
}

impl Daemon {
    pub async fn load_sessions(self: &Arc<Self>) {
        crate::browser::remove_leftover_profiles(&self.paths);
        crate::command_check::remove_leftover_copies(&self.paths.worktrees());
        let Ok(entries) = std::fs::read_dir(self.paths.sessions()) else { return };
        let mut recover: Vec<(Arc<Session>, String)> = Vec::new();
        for entry in entries.flatten() {
            let dir = entry.path();
            match entry.file_type() {
                Ok(t) if t.is_dir() => {}
                Ok(t) if t.is_symlink() => {
                    tracing::warn!(path = %dir.display(), "a link in the session store is not loaded");
                    continue;
                }
                _ => continue,
            }
            let Some(s) = self.load_session_dir(&dir) else { continue };
            let kind = s.lock().info.kind;
            match kind {
                SessionKind::Terminal => {
                    self.end_restored_terminal(&s);
                    let run_by_hive = [crate::environment::ENVIRONMENT_LABEL, crate::command_check::CHECK_LABEL];
                    if run_by_hive.iter().any(|label| s.lock().info.labels.contains_key(*label)) {
                        crate::environment::leftovers::end_processes_of(&s.id);
                        self.remove_session(&s);
                    }
                }
                SessionKind::Agent => {
                    let recovery = self.suspend_restored_agent(&s);
                    if s.lock().private.environment_active {
                        self.report_environment(&s.id, &crate::environment::EnvironmentReport::restarted());
                    }
                    if let Some(recovery) = recovery {
                        if let Err(e) = self.start_egress(&s) {
                            tracing::warn!(session = %s.id, error = %e, "egress proxy could not be restarted");
                        }
                        match agent::create(self.clone(), s.clone(), false) {
                            Ok(h) => {
                                self.agents.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(s.id.clone(), h);
                                if let Some(text) = recovery {
                                    recover.push((s, text));
                                }
                            }
                            Err(e) => tracing::warn!(session = %s.id, error = %e, "agent runtime could not be restored"),
                        }
                    }
                }
            }
        }
        for (s, text) in recover {
            if let Some(h) = self.agent_handle(&s.id) {
                if let Err(e) = h.start_turn(text, "recovery", vec![]).await {
                    tracing::warn!(session = %s.id, error = %e, "recovery turn failed");
                }
            }
        }
        self.retention();
    }

    fn load_session_dir(&self, dir: &Path) -> Option<Arc<Session>> {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if entry.file_type().is_ok_and(|t| t.is_symlink()) {
                tracing::warn!(path = %entry.path().display(), "a link in a session folder is never read");
            }
        }
        #[cfg(unix)]
        if self.caps.root {
            let _ = nix::unistd::chown(dir, Some(nix::unistd::Uid::from_raw(0)), Some(nix::unistd::Gid::from_raw(0)));
            let _ = store::set_mode(dir, 0o700);
        }
        let file = session::load_session_file(dir).or_else(|| reconstruct_from_events(dir));
        let SessionFile { session: info, mut private } = file?;
        let roots = self.workspace_roots();
        let kind = info.kind;
        #[cfg(unix)]
        let lifecycle = info.lifecycle;
        private.env.retain(|k, _| !isolation::is_denied_env(k));
        if kind == SessionKind::Agent {
            let (name, value) = agent::policy::NO_FILE_MENTIONS;
            private.env.insert(name.into(), value.into());
        }
        let codex = private.agent_spec.as_ref().and_then(|a| a.provider.as_deref()) == Some(agent::PROVIDER_CODEX);
        let planned = isolation::plan(&self.caps, &self.cfg, private.isolation.as_ref(), &roots, kind == SessionKind::Agent, |k| self.uids.uid_for(k))
            .and_then(|mut plan| {
                if codex {
                    plan.exempt_codex_from_seatbelt(&self.cfg, private.isolation.as_ref())?;
                }
                let cwd = isolation::confine(&roots, &info.cwd)?;
                isolation::refuse_state_path(&cwd, &self.paths.state, "working directory")?;
                isolation::refuse_protected_path(&cwd, self.host_home().as_deref(), "working directory")?;
                isolation::refuse_unprotected_codex(&plan, &cwd, self.host_home().as_deref())?;
                for writable in &plan.writable {
                    isolation::refuse_protected_path(writable, self.host_home().as_deref(), "writable path")?;
                }
                for extra in plan.readable.iter().chain(plan.writable.iter()) {
                    isolation::refuse_state_path(extra, &self.paths.state, "extra path")?;
                }
                Ok(plan)
            });
        match planned {
            Ok(plan) => {
                if let Some(uid) = plan.uid {
                    private.env.insert("HOME".into(), self.paths.homes().join(uid.to_string()).to_string_lossy().into_owned());
                    #[cfg(unix)]
                    if lifecycle != Lifecycle::Exited {
                        if let Err(e) = self.prepare_exchange_dir(&info.id, uid) {
                            tracing::warn!(session = %info.id, error = %e, "exchange dir could not be prepared");
                        }
                    }
                }
                private.plan = plan;
            }
            Err(e) => {
                tracing::warn!(session = %info.id, error = %e.message, "isolation of a persisted session is not available any more");
                private.plan = isolation::Plan { uid: None, ..Default::default() };
                private.agent_spec = None;
            }
        }
        let s = Session::new(info.id.clone(), dir.to_path_buf(), info, private);
        self.bus.set_labels(&s.id, &s.lock().info.labels);
        self.register(&s);
        Some(s)
    }

    fn end_restored_terminal(&self, s: &Arc<Session>) {
        let mut st = s.lock();
        if st.info.lifecycle != Lifecycle::Exited {
            self.set_lifecycle(s, &mut st, Lifecycle::Exited);
            st.info.ended_at = Some(now_iso());
            if let Some(t) = st.info.terminal.as_mut() {
                t.controller = None;
            }
            self.emit(s, &mut st, "session.exited", json!({"exitCode": null, "signal": null, "reason": "daemon_restart"}));
            self.set_status(s, &mut st, SessionStatus::Error, Some("daemon_restart".into()));
            s.persist_locked(&st);
        }
        drop(st);
    }

    fn suspend_restored_agent(&self, s: &Arc<Session>) -> Option<Option<String>> {
        let mut st = s.lock();
        if st.info.lifecycle == Lifecycle::Exited {
            return None;
        }
        if let Some(pid) = st.info.pid {
            agent::kill_stale_process(pid);
        }
        if matches!(st.info.lifecycle, Lifecycle::Running | Lifecycle::Starting) {
            self.set_lifecycle(s, &mut st, Lifecycle::Suspended);
        }
        let stale: Vec<CoreApproval> = std::mem::take(&mut st.info.pending_approvals);
        for a in stale {
            self.emit(
                s,
                &mut st,
                "approval.resolved",
                json!({"requestId": a.request_id, "decision": "cancelled", "message": "Interrupted by a hive5-core restart", "decidedBy": null}),
            );
            remember_decided(&mut st.private, &a.request_id);
        }
        let in_progress = st.info.agent.as_ref().is_some_and(|a| a.turn_in_progress);
        let mut recovery = None;
        if in_progress {
            let (turn, csid) = st.info.agent.as_ref().map_or((0, None), |a| (a.turns, a.claude_session_id.clone()));
            let msg = "Interrupted by a hive5-core restart";
            if let Some(a) = st.info.agent.as_mut() {
                a.turn_in_progress = false;
                a.last_error = Some(msg.into());
                a.last_result = None;
            }
            st.private.current_input = None;
            self.emit(
                s,
                &mut st,
                "agent.turn.finished",
                json!({"turn": turn, "status": "interrupted", "result": null, "error": msg, "usage": null, "claudeSessionId": csid}),
            );
            recovery = st.private.agent_spec.as_ref().and_then(|sp| sp.recovery_prompt.clone()).filter(|r| !r.is_empty());
            if recovery.is_none() {
                self.set_status(s, &mut st, SessionStatus::Error, Some(msg.into()));
            }
        } else if st.info.status == SessionStatus::Working || st.info.status == SessionStatus::Blocked {
            self.set_status(s, &mut st, SessionStatus::Idle, None);
        }
        s.persist_locked(&st);
        drop(st);
        Some(recovery)
    }
}

fn reconstruct_from_events(dir: &Path) -> Option<SessionFile> {
    let (events, _) = read_session_events(dir, 0, usize::MAX);
    let mut info: Option<CoreSession> = None;
    for e in &events {
        match e.kind.as_str() {
            "session.created" | "session.updated" => {
                if let Ok(s) = serde_json::from_value::<CoreSession>(e.data["session"].clone()) {
                    info = Some(s);
                }
            }
            "session.status" => {
                if let Some(i) = info.as_mut() {
                    if let Ok(st) = serde_json::from_value(e.data["status"].clone()) {
                        i.status = st;
                    }
                    if let Ok(lc) = serde_json::from_value(e.data["lifecycle"].clone()) {
                        i.lifecycle = lc;
                    }
                    i.status_reason = e.data["reason"].as_str().map(str::to_string);
                }
            }
            _ => {}
        }
        if let Some(i) = info.as_mut() {
            i.last_seq = e.seq;
            i.updated_at.clone_from(&e.ts);
        }
    }
    let mut info = info?;
    if info.lifecycle != Lifecycle::Exited {
        info.lifecycle = Lifecycle::Exited;
        info.status = SessionStatus::Error;
        info.status_reason = Some("state_lost".into());
        info.ended_at = Some(now_iso());
    }
    info.pending_approvals.clear();
    if let Some(a) = info.agent.as_mut() {
        a.turn_in_progress = false;
    }
    tracing::warn!(session = %info.id, status = status_name(info.status), "session reconstructed from events.ndjson");
    Some(SessionFile { session: info, private: PrivateState::default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reconstructs_from_events() {
        let dir = tempfile::tempdir().unwrap();
        let session = json!({"id":"s_1","kind":"terminal","name":null,"labels":{},"status":"idle","statusReason":null,"lifecycle":"running","cwd":"/tmp","pid":1,
            "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","endedAt":null,"lastSeq":1,
            "isolation":{"uid":null,"sandbox":"none","envKeys":[]},"pendingApprovals":[],"agent":null,
            "terminal":{"command":["sh"],"cols":80,"rows":24,"title":null,"exitCode":null,"controller":null}});
        let lines = [
            json!({"seq":1,"ts":"t1","sessionId":"s_1","type":"session.created","data":{"session":session}}),
            json!({"seq":2,"ts":"t2","sessionId":"s_1","type":"session.status","data":{"status":"working","previous":"idle","reason":null,"lifecycle":"running"}}),
        ];
        store::write_atomic(&dir.path().join("events.ndjson"), lines.iter().map(|l| l.to_string() + "\n").collect::<String>().as_bytes(), 0o600).unwrap();
        let f = reconstruct_from_events(dir.path()).unwrap();
        assert_eq!(f.session.last_seq, 2);
        assert_eq!(f.session.lifecycle, Lifecycle::Exited);
    }
}
