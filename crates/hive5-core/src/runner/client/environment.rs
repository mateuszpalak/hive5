use std::path::PathBuf;
use std::sync::Arc;

use super::jobs::planned_isolation;
use super::Job;
use crate::daemon::Daemon;
use crate::environment::{self, EnvironmentReason, EnvironmentReport, EnvironmentState, Prepared, RunSession};

pub(super) struct JobEnvironment(Option<Result<Prepared, EnvironmentReport>>);

impl JobEnvironment {
    pub(super) async fn prepare(d: &Arc<Daemon>, job: &Job) -> Self {
        let Some(spec) = job.environment.clone() else { return Self(None) };
        Self(Some(match planned_isolation(d, job, false) {
            Ok((isolation, _)) => environment::prepare(d, spec, isolation, job.permission_mode).await,
            Err(_) => Err(EnvironmentReport::new(EnvironmentState::Unavailable, None).because(EnvironmentReason::Isolation)),
        }))
    }

    fn prepared(&self) -> Option<&Prepared> {
        self.0.as_ref().and_then(|e| e.as_ref().ok())
    }

    pub(super) fn device_port(&self) -> Option<u16> {
        self.prepared().map(Prepared::device_port)
    }

    pub(super) fn instructions(&self, job: &Job) -> (String, Option<String>) {
        let system_prompt = job.system_prompt.clone().filter(|s| !s.is_empty());
        let Some(section) = self.prepared().map(Prepared::prompt_section) else { return (job.prompt.clone(), system_prompt) };
        let resumed_with_its_first_instructions = job.resume_session_id.as_deref().is_some_and(|r| !r.is_empty());
        if resumed_with_its_first_instructions {
            (format!("{}\n\n{section}", job.prompt), system_prompt)
        } else {
            (job.prompt.clone(), Some(system_prompt.map_or_else(|| section.clone(), |s| format!("{s}\n\n{section}"))))
        }
    }

    pub(super) fn begin(self, d: &Arc<Daemon>, run_id: &str, session_id: &str, cwd: PathBuf) {
        match self.0 {
            Some(Ok(prepared)) => prepared.launch(d, RunSession { run_id: run_id.to_string(), session_id: session_id.to_string(), cwd }),
            Some(Err(report)) => d.report_environment(session_id, &report),
            None => {}
        }
    }
}
