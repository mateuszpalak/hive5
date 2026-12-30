use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tokio::sync::watch;
use tokio::time::Instant;

use super::{
    output, EnvironmentReason, EnvironmentReport, EnvironmentState, EnvironmentStep, Prepared, RunSession, RunningApp, ENVIRONMENT_LABEL, PORT_VARIABLE,
};
use crate::daemon::{Daemon, StartExtras};
use crate::session::{ApprovalAnswer, Session};
use crate::signal::StopSignal;
use crate::types::{Labels, Lifecycle, PermissionMode, SessionStartParams, TerminalSessionSpec};

const SETUP_TIMEOUT: Duration = Duration::from_secs(600);
const READY_TIMEOUT: Duration = Duration::from_secs(120);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const POLL_EVERY: Duration = Duration::from_millis(500);
const IDLE_AGENT_GRACE: Duration = Duration::from_secs(30);
const SCREEN_COLS: u16 = 200;
const SCREEN_ROWS: u16 = 50;
const SCROLLBACK: usize = 1000;
const APPROVAL_TOOL: &str = "Bash";

pub(super) struct EnvironmentRun {
    d: Arc<Daemon>,
    prepared: Prepared,
    run: RunSession,
    running: watch::Sender<Option<RunningApp>>,
}

fn shell(command: &str) -> Vec<String> {
    let (program, flag) = if cfg!(windows) { ("cmd", "/C") } else { ("/bin/sh", "-c") };
    vec![program.into(), flag.into(), command.into()]
}

fn exit_of(session: &Session) -> Option<Option<i64>> {
    let st = session.lock();
    let exited = st.info.lifecycle == Lifecycle::Exited;
    let code = st.info.terminal.as_ref().and_then(|t| t.exit_code);
    drop(st);
    exited.then_some(code)
}

impl EnvironmentRun {
    pub(super) fn new(d: Arc<Daemon>, prepared: Prepared, run: RunSession, running: watch::Sender<Option<RunningApp>>) -> Self {
        Self { d, prepared, run, running }
    }

    pub(super) async fn supervise(self, mut stop: watch::Receiver<bool>) {
        let agent_left = tokio::select! {
            biased;
            _ = stop.wait_for(|stop| *stop) => false,
            () = self.agent_is_gone() => true,
            () = self.keep_running() => false,
        };
        self.end_sessions().await;
        if agent_left {
            self.report(&EnvironmentReport::new(EnvironmentState::Stopped, None));
        } else {
            self.d.environment_ended(&self.run.session_id);
        }
    }

    async fn agent_is_gone(&self) {
        let mut idle_since: Option<Instant> = None;
        loop {
            tokio::time::sleep(POLL_EVERY).await;
            let Ok(agent) = self.d.get(&self.run.session_id) else { return };
            let st = agent.lock();
            let exited = st.info.lifecycle == Lifecycle::Exited;
            let working = st.info.agent.as_ref().is_some_and(|a| a.turn_in_progress);
            drop(st);
            if exited {
                return;
            }
            idle_since = if working { None } else { idle_since.or_else(|| Some(Instant::now())) };
            if idle_since.is_some_and(|t| t.elapsed() >= IDLE_AGENT_GRACE) {
                return;
            }
        }
    }

    async fn keep_running(&self) {
        let failure = self.run_steps().await;
        self.end_sessions().await;
        self.report(&failure);
        std::future::pending::<()>().await;
    }

    async fn run_steps(&self) -> EnvironmentReport {
        if let Some(setup) = self.prepared.spec.setup.clone() {
            if let Err(failure) = self.set_up(&setup).await {
                return failure;
            }
        }
        match self.start_app().await {
            Ok(never) => match never {},
            Err(failure) => failure,
        }
    }

    async fn set_up(&self, command: &str) -> Result<(), EnvironmentReport> {
        let session = self.approved_session(EnvironmentStep::Setup, EnvironmentState::Setup, command).await?;
        let deadline = Instant::now() + SETUP_TIMEOUT;
        loop {
            match exit_of(&session) {
                Some(Some(0)) => return Ok(()),
                Some(code) => return Err(self.failure(EnvironmentStep::Setup, EnvironmentReason::Exited, code, &session)),
                None if Instant::now() >= deadline => return Err(self.failure(EnvironmentStep::Setup, EnvironmentReason::TimedOut, None, &session)),
                None => tokio::time::sleep(POLL_EVERY).await,
            }
        }
    }

    async fn start_app(&self) -> Result<std::convert::Infallible, EnvironmentReport> {
        let command = self.prepared.spec.start.clone();
        let session = self.approved_session(EnvironmentStep::Start, EnvironmentState::Starting, &command).await?;
        let base = format!("http://127.0.0.1:{}", self.prepared.device_port());
        let probe = Probe::new(&format!("{base}{}", self.prepared.spec.health_path));
        let deadline = Instant::now() + READY_TIMEOUT;
        let mut ready = false;
        loop {
            if let Some(code) = exit_of(&session) {
                return Err(self.failure(EnvironmentStep::Start, EnvironmentReason::Exited, code, &session));
            }
            if !ready {
                if probe.answers().await {
                    ready = true;
                    self.running.send_replace(Some(self.prepared.running_app(self.run.cwd.clone())));
                    self.report(&EnvironmentReport { url: Some(base.clone()), ..EnvironmentReport::new(EnvironmentState::Ready, None) });
                } else if Instant::now() >= deadline {
                    return Err(self.failure(EnvironmentStep::Health, EnvironmentReason::TimedOut, None, &session));
                }
            }
            tokio::time::sleep(POLL_EVERY).await;
        }
    }

    async fn approved_session(&self, step: EnvironmentStep, state: EnvironmentState, command: &str) -> Result<Arc<Session>, EnvironmentReport> {
        let failed = |reason| EnvironmentReport::new(EnvironmentState::Failed, Some(step)).because(reason);
        if self.prepared.mode != PermissionMode::Full {
            self.report(&EnvironmentReport::new(EnvironmentState::WaitingApproval, Some(step)));
        }
        let input = json!({"command": command, "description": "Project environment (command from the project settings)"});
        match self.d.permission_request(&self.run.session_id, APPROVAL_TOOL.into(), input, None).await {
            ApprovalAnswer::Allow { .. } => {}
            ApprovalAnswer::Deny { .. } => return Err(failed(EnvironmentReason::Denied)),
        }
        self.report(&EnvironmentReport::new(state, Some(step)));
        self.start_session(step, command).await.map_err(|e| {
            tracing::warn!(run = %self.run.run_id, error = %e.message, "a step of the project environment did not start");
            failed(EnvironmentReason::CouldNotStart)
        })
    }

    async fn start_session(&self, step: EnvironmentStep, command: &str) -> crate::error::RpcResult<Arc<Session>> {
        let mut env = self.prepared.values.clone();
        env.insert(PORT_VARIABLE.into(), self.prepared.address.app_port().to_string());
        let params = SessionStartParams {
            kind: "terminal".into(),
            name: Some(if step == EnvironmentStep::Setup { "Project environment: setup" } else { "Project environment: app" }.into()),
            labels: Some(Labels::from([(ENVIRONMENT_LABEL.to_string(), self.run.run_id.clone())])),
            cwd: self.run.cwd.to_string_lossy().into_owned(),
            env: Some(env),
            isolation: Some(self.prepared.isolation.clone()),
            idempotency_key: None,
            agent: None,
            terminal: Some(TerminalSessionSpec {
                command: Some(shell(command)),
                cols: Some(SCREEN_COLS),
                rows: Some(SCREEN_ROWS),
                scrollback: Some(SCROLLBACK),
            }),
        };
        let ingress = match &self.prepared.address {
            super::Address::Tunnel { ingress, app_port } if step != EnvironmentStep::Setup => Some(ingress.feed(*app_port)),
            _ => None,
        };
        let (info, _) = self.d.start_session_with(params, StartExtras { ingress, ..Default::default() }).await?;
        self.d.get(&info.id)
    }

    fn failure(&self, step: EnvironmentStep, reason: EnvironmentReason, exit_code: Option<i64>, session: &Session) -> EnvironmentReport {
        let lines = self.d.terminal_lines(&session.id, SCROLLBACK);
        EnvironmentReport {
            exit_code,
            output: output::shown(&lines, &self.prepared.values),
            ..EnvironmentReport::new(EnvironmentState::Failed, Some(step)).because(reason)
        }
    }

    fn report(&self, report: &EnvironmentReport) {
        self.d.report_environment(&self.run.session_id, report);
    }

    async fn end_sessions(&self) {
        self.running.send_replace(None);
        let own = |s: &Arc<Session>| s.lock().info.labels.get(ENVIRONMENT_LABEL) == Some(&self.run.run_id);
        for session in self.d.all_sessions().into_iter().filter(own) {
            if let Err(e) = self.d.kill(&session.id, StopSignal::Term, true).await {
                tracing::warn!(run = %self.run.run_id, error = %e.message, "a step of the project environment could not be stopped");
            }
            let id = session.id.clone();
            let _ = tokio::task::spawn_blocking(move || super::leftovers::end_processes_of(&id)).await;
        }
    }
}

struct Probe {
    client: Option<reqwest::Client>,
    url: String,
}

impl Probe {
    fn new(url: &str) -> Self {
        let client = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(PROBE_TIMEOUT).build();
        Self { client: client.ok(), url: url.to_string() }
    }

    async fn answers(&self) -> bool {
        let Some(client) = &self.client else { return false };
        client.get(&self.url).send().await.is_ok_and(|r| r.status().is_success() || r.status().is_redirection())
    }
}
