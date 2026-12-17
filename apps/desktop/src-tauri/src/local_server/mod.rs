mod docker;
mod env_file;
mod progress;
#[cfg(test)]
pub(crate) use env_file::hex_lower;
mod status;
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::error::{CommandError, CommandResult};
use crate::ipc::LocalServerStatus;

pub use docker::*;
pub use env_file::*;
pub use progress::*;
pub use status::*;

pub const COMPOSE_YML: &str = include_str!("../../../../../deploy/compose.yml");

pub const PROJECT: &str = "hive5-local";
pub const DIR_NAME: &str = "local-server";
const SERVER_SERVICE: &str = "hive-server";
const DEFAULT_PORT: u16 = 3000;
const PORT_SPAN: u16 = 100;
pub const SETUP_TOKEN_PREFIX: &str = "hive_setup_";

const MAX_OUTPUT: u64 = 256 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const PS_TIMEOUT: Duration = Duration::from_secs(30);
const PULL_TIMEOUT: Duration = Duration::from_secs(20 * 60);
const PULL_IDLE: Duration = Duration::from_secs(5 * 60);
const OUTPUT_GRACE: Duration = Duration::from_secs(2);
const UP_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const STOP_TIMEOUT: Duration = Duration::from_secs(150);
const HEALTH_WAIT: Duration = Duration::from_secs(4 * 60);
const HEALTH_POLL: Duration = Duration::from_secs(2);
const HTTP_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct LocalServerManager {
    op: tokio::sync::Mutex<()>,
    starting: AtomicBool,
}

struct StartingFlag<'a>(&'a AtomicBool);

impl Drop for StartingFlag<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

pub fn app_dir(app: &tauri::AppHandle) -> CommandResult<PathBuf> {
    use tauri::Manager;
    Ok(app.path().app_data_dir().map_err(|e| CommandError::io(e.to_string()))?.join(DIR_NAME))
}

pub async fn status(mgr: &LocalServerManager, dir: &Path) -> LocalServerStatus {
    let starting = mgr.starting.load(Ordering::SeqCst);
    match open_project(dir).await {
        Ok((project, env)) => project_status(&project, &env, starting).await,
        Err(status) => status,
    }
}

pub async fn start(mgr: &LocalServerManager, dir: &Path, progress: ProgressSink<'_>) -> CommandResult<LocalServerStatus> {
    start_project(mgr, dir, PROJECT, progress).await
}

async fn pull_images(project: &Project, progress: ProgressSink<'_>) -> CommandResult<Output> {
    let total = match project.compose(&["config", "--images"], PROBE_TIMEOUT).await {
        Ok(o) if o.success => u32::try_from(o.stdout.lines().filter(|l| !l.trim().is_empty()).count()).ok(),
        _ => None,
    };
    let mut counter = PullCounter::new(total);
    progress(counter.progress());
    let limits = Limits { total: PULL_TIMEOUT, idle: Some(PULL_IDLE) };
    project
        .compose_observed(&["pull"], &limits, &mut |line| {
            if counter.observe(line) {
                progress(counter.progress());
            }
        })
        .await
}

pub async fn start_project(mgr: &LocalServerManager, dir: &Path, name: &str, progress: ProgressSink<'_>) -> CommandResult<LocalServerStatus> {
    let Ok(_op) = mgr.op.try_lock() else {
        return Err(CommandError::io("the local server is already being started or stopped"));
    };
    progress(LocalServerProgress::step(LocalServerStep::CheckingDocker));
    let Some(docker) = find_docker() else { return Ok(LocalServerStatus::DockerMissing) };
    if let Err(status) = check_engine(&docker).await {
        return Ok(status);
    }
    mgr.starting.store(true, Ordering::SeqCst);
    let starting = StartingFlag(&mgr.starting);

    progress(LocalServerProgress::step(LocalServerStep::Preparing));
    create_private_dir(dir)?;
    std::fs::write(dir.join("compose.yml"), COMPOSE_YML).map_err(|e| CommandError::io(format!("could not write compose.yml: {e}")))?;
    let (env, created) = ensure_env(dir, || pick_port(DEFAULT_PORT, port_is_free))?;
    if created {
        log::info!("local server: created its settings in {} (port {})", dir.display(), env.port);
    }
    let project = Project { docker, dir: dir.to_path_buf(), name: name.into() };
    let secrets = env.secret_refs();

    let pull_error = match pull_images(&project, progress).await {
        Ok(o) if o.success => None,
        Ok(o) => tail_redacted(&o.stderr, &secrets),
        Err(e) => Some(e.message().to_string()),
    };
    if let Some(e) = &pull_error {
        log::warn!("local server: pulling the images failed, trying the local ones: {e}");
    }

    progress(LocalServerProgress::step(LocalServerStep::StartingContainers));
    let up = match project.compose(&["up", "-d", "--remove-orphans"], UP_TIMEOUT).await {
        Ok(up) => up,
        Err(e) => return Err(with_pull_error(e.message().to_string(), pull_error)),
    };
    if !up.success {
        let message = tail_redacted(&up.stderr, &secrets).unwrap_or_else(|| "docker compose up failed".into());
        return Err(with_pull_error(message, pull_error));
    }

    progress(LocalServerProgress::step(LocalServerStep::WaitingForServer));
    let client = http_client()?;
    let deadline = tokio::time::Instant::now() + HEALTH_WAIT;
    while tokio::time::Instant::now() < deadline {
        if healthy(&client, env.port).await {
            log::info!("local server: running on {}", env.url());
            return Ok(LocalServerStatus::Running { url: env.url(), port: env.port });
        }
        if let LocalServerStatus::Unhealthy { detail, .. } = project_status(&project, &env, false).await {
            if detail.as_deref().is_some_and(|d| d.contains("stopped") || d.contains("restarting")) {
                break;
            }
        }
        tokio::time::sleep(HEALTH_POLL).await;
    }
    drop(starting);
    Ok(project_status(&project, &env, false).await)
}

fn with_pull_error(message: String, pull_error: Option<String>) -> CommandError {
    CommandError::io(match pull_error {
        Some(p) => format!("{message} (pulling the images failed too: {p})"),
        None => message,
    })
}

pub async fn stop(mgr: &LocalServerManager, dir: &Path) -> CommandResult<LocalServerStatus> {
    stop_project(mgr, dir, PROJECT).await
}

pub async fn stop_project(mgr: &LocalServerManager, dir: &Path, name: &str) -> CommandResult<LocalServerStatus> {
    let _op = mgr.op.lock().await;
    let (mut project, env) = match open_project(dir).await {
        Ok(p) => p,
        Err(status) => return Ok(status),
    };
    project.name = name.into();
    if project.dir.join("compose.yml").is_file() {
        let out = project.compose(&["stop"], STOP_TIMEOUT).await?;
        if !out.success {
            return Err(CommandError::io(tail_redacted(&out.stderr, &env.secret_refs()).unwrap_or_else(|| "docker compose stop failed".into())));
        }
    }
    Ok(project_status(&project, &env, false).await)
}

pub async fn setup_token(dir: &Path) -> CommandResult<Option<String>> {
    let Some(env) = read_env(dir)? else { return Ok(None) };
    let Some(token) = env.setup_token.clone() else { return Ok(None) };
    let client = http_client()?;
    Ok(if needs_setup(&client, env.port).await == Some(true) { Some(token) } else { None })
}
