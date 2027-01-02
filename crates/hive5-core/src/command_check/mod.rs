mod copy;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use tokio::time::Instant;

use crate::daemon::{Daemon, StartExtras};
use crate::environment::{leftovers, output, shell_command, values, without_mcp_origins};
use crate::runner::sandbox::JobSandbox;
use crate::session::Session;
use crate::signal::StopSignal;
use crate::types::{IsolationOptions, Labels, NetworkPolicy, SessionStartParams, TerminalSessionSpec};

pub use copy::remove_leftover_copies;

pub const CHECK_LABEL: &str = "hive.commandCheck";
const SETUP_TIMEOUT: Duration = Duration::from_secs(600);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(600);
const TOTAL_TIMEOUT: Duration = Duration::from_secs(1800);
const POLL_EVERY: Duration = Duration::from_millis(200);
const MAX_COMMANDS: usize = 5;
const MAX_COMMAND_BYTES: usize = 8000;
const SCREEN_COLS: u16 = 200;
const SCREEN_ROWS: u16 = 50;
const SCROLLBACK: usize = 1000;
const NO_QUESTIONS: (&str, &str) = ("CI", "true");

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedCommand {
    pub name: String,
    pub command: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandCheckRequest {
    pub cwd: String,
    pub commit: String,
    pub tree: String,
    pub repo_id: String,
    pub setup: Option<String>,
    #[serde(default)]
    pub variables: Vec<String>,
    pub commands: Vec<NamedCommand>,
    pub sandbox: Option<JobSandbox>,
    pub network: Option<NetworkPolicy>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandCheckReason {
    Invalid,
    Busy,
    NoFiles,
    MissingVariables,
    Isolation,
    CouldNotStart,
    SetupFailed,
    TimedOut,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandResult {
    pub name: String,
    pub reason: Option<CommandCheckReason>,
    pub exit_code: Option<i64>,
    pub output: Option<String>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommandCheckResult {
    pub commit: String,
    pub commands: Vec<CommandResult>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommandCheckError {
    pub code: CommandCheckReason,
    pub message: String,
    pub output: Option<String>,
}

impl CommandCheckError {
    pub fn new(code: CommandCheckReason, message: impl Into<String>) -> Self {
        Self { code, message: crate::util::truncate_chars(&message.into(), 2000), output: None }
    }
}

pub struct CommandCheckHub {
    one_at_a_time: Semaphore,
}

impl Default for CommandCheckHub {
    fn default() -> Self {
        Self { one_at_a_time: Semaphore::new(1) }
    }
}

struct Ended {
    reason: Option<CommandCheckReason>,
    exit_code: Option<i64>,
    output: Option<String>,
    took: Duration,
}

struct Check<'a> {
    d: &'a Arc<Daemon>,
    id: String,
    folder: PathBuf,
    isolation: IsolationOptions,
    values: BTreeMap<String, String>,
    deadline: Instant,
}

fn validate(request: &CommandCheckRequest) -> Result<(), CommandCheckError> {
    let commands = request.commands.iter().map(|c| &c.command).chain(&request.setup);
    let usable = |command: &String| !command.trim().is_empty() && command.len() <= MAX_COMMAND_BYTES && !command.contains('\0');
    let named = crate::review_git::is_sha(&request.commit) && crate::review_git::is_sha(&request.tree);
    if !named || request.commands.is_empty() || request.commands.len() > MAX_COMMANDS || !commands.into_iter().all(usable) {
        return Err(CommandCheckError::new(CommandCheckReason::Invalid, "Invalid command check"));
    }
    Ok(())
}

fn values_for(d: &Daemon, request: &CommandCheckRequest) -> Result<BTreeMap<String, String>, CommandCheckError> {
    let missing = |names: &[&String]| {
        let names: Vec<&str> = names.iter().map(|n| n.as_str()).collect();
        CommandCheckError::new(CommandCheckReason::MissingVariables, format!("No value on this device for: {}", names.join(", ")))
    };
    let stored = values::load(&d.paths, &request.repo_id).map_err(|e| {
        tracing::warn!(error = %e, "the environment variables of a repository cannot be read");
        missing(&request.variables.iter().collect::<Vec<_>>())
    })?;
    let without_value: Vec<&String> = request.variables.iter().filter(|name| !stored.contains_key(*name)).collect();
    if !without_value.is_empty() {
        return Err(missing(&without_value));
    }
    Ok(stored.into_iter().filter(|(name, _)| request.variables.contains(name)).collect())
}

pub async fn run(d: &Arc<Daemon>, repo: PathBuf, request: CommandCheckRequest, isolation: IsolationOptions) -> Result<CommandCheckResult, CommandCheckError> {
    validate(&request)?;
    let Ok(_turn) = d.command_checks.one_at_a_time.try_acquire() else {
        return Err(CommandCheckError::new(CommandCheckReason::Busy, "Another check is running on this device"));
    };
    let values = values_for(d, &request)?;
    let isolation = without_mcp_origins(isolation);
    d.terminal_plan(&isolation).map_err(|e| CommandCheckError::new(CommandCheckReason::Isolation, e.message))?;
    let id = uuid::Uuid::new_v4().to_string();
    let copy = copy::CleanCopy::of(&repo, &d.paths.worktrees(), &id, &request.commit, &request.tree)
        .await
        .map_err(|e| CommandCheckError::new(CommandCheckReason::NoFiles, e))?;
    let check = Check { d, id, folder: copy.folder().to_path_buf(), isolation, values, deadline: Instant::now() + TOTAL_TIMEOUT };
    let result = check.run_all(&request).await;
    check.end_sessions().await;
    copy.remove().await;
    Ok(CommandCheckResult { commit: request.commit, commands: result? })
}

impl Check<'_> {
    async fn run_all(&self, request: &CommandCheckRequest) -> Result<Vec<CommandResult>, CommandCheckError> {
        if let Some(setup) = &request.setup {
            let ended = self.run_one("setup", setup, SETUP_TIMEOUT).await;
            if ended.reason.is_some() || ended.exit_code != Some(0) {
                let code = ended.exit_code.map_or_else(|| "no exit code".to_string(), |c| format!("exit code {c}"));
                return Err(CommandCheckError {
                    output: ended.output,
                    ..CommandCheckError::new(CommandCheckReason::SetupFailed, format!("The setup command did not succeed ({code})"))
                });
            }
        }
        let mut results = Vec::with_capacity(request.commands.len());
        for NamedCommand { name, command } in &request.commands {
            let ended = self.run_one(name, command, COMMAND_TIMEOUT).await;
            results.push(CommandResult {
                name: name.clone(),
                reason: ended.reason,
                exit_code: ended.exit_code,
                output: ended.output,
                duration_ms: u64::try_from(ended.took.as_millis()).unwrap_or(u64::MAX),
            });
        }
        Ok(results)
    }

    async fn run_one(&self, name: &str, command: &str, limit: Duration) -> Ended {
        let began = Instant::now();
        let deadline = self.deadline.min(began + limit);
        let ended = |reason, exit_code, output| Ended { reason, exit_code, output, took: began.elapsed() };
        if began >= deadline {
            return ended(Some(CommandCheckReason::TimedOut), None, None);
        }
        let session = match self.start(name, command).await {
            Ok(session) => session,
            Err(e) => {
                tracing::warn!(error = %e.message, "a command check did not start");
                return ended(Some(CommandCheckReason::CouldNotStart), None, None);
            }
        };
        let exit = loop {
            if let Some(exit) = session.exit_of_terminal() {
                break Some(exit);
            }
            if Instant::now() >= deadline {
                break None;
            }
            tokio::time::sleep(POLL_EVERY).await;
        };
        let shown = output::shown(&self.d.terminal_lines(&session.id, SCROLLBACK), &self.values);
        self.end(&session).await;
        match exit {
            Some(Some(code)) => ended(None, Some(code), shown),
            Some(None) => ended(Some(CommandCheckReason::CouldNotStart), None, shown),
            None => ended(Some(CommandCheckReason::TimedOut), None, shown),
        }
    }

    async fn start(&self, name: &str, command: &str) -> crate::error::RpcResult<Arc<Session>> {
        let mut env = self.values.clone();
        env.entry(NO_QUESTIONS.0.into()).or_insert_with(|| NO_QUESTIONS.1.into());
        let params = SessionStartParams {
            kind: "terminal".into(),
            name: Some(format!("Check: {name}")),
            labels: Some(Labels::from([(CHECK_LABEL.to_string(), self.id.clone())])),
            cwd: self.folder.to_string_lossy().into_owned(),
            env: Some(env),
            isolation: Some(self.isolation.clone()),
            idempotency_key: None,
            agent: None,
            terminal: Some(TerminalSessionSpec {
                command: Some(shell_command(command)),
                cols: Some(SCREEN_COLS),
                rows: Some(SCREEN_ROWS),
                scrollback: Some(SCROLLBACK),
            }),
        };
        let (info, _) = self.d.start_session_with(params, StartExtras::default()).await?;
        self.d.get(&info.id)
    }

    async fn end(&self, session: &Arc<Session>) {
        if let Err(e) = self.d.kill(&session.id, StopSignal::Term, true).await {
            tracing::warn!(error = %e.message, "a command check could not be stopped");
        }
        let id = session.id.clone();
        let _ = tokio::task::spawn_blocking(move || leftovers::end_processes_of(&id)).await;
    }

    async fn end_sessions(&self) {
        let own = |s: &Arc<Session>| s.lock().info.labels.get(CHECK_LABEL) == Some(&self.id);
        for session in self.d.all_sessions().into_iter().filter(own) {
            self.end(&session).await;
        }
    }
}
