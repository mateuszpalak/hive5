use std::path::Path;

use serde::Deserialize;

use super::{check_engine, find_docker, local_url, read_env, tail_redacted, LocalEnv, Project, HTTP_TIMEOUT, PS_TIMEOUT, SERVER_SERVICE};
use crate::error::{CommandError, CommandResult};
use crate::ipc::LocalServerStatus;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct PsEntry {
    #[serde(rename = "Service", default)]
    pub service: String,
    #[serde(rename = "State", default)]
    pub state: String,
    #[serde(rename = "Health", default)]
    pub health: String,
    #[serde(rename = "ExitCode", default)]
    pub exit_code: i64,
}

pub fn parse_ps(stdout: &str) -> Result<Vec<PsEntry>, String> {
    let text = stdout.trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    if text.starts_with('[') {
        return serde_json::from_str(text).map_err(|e| format!("unexpected docker compose ps output: {e}"));
    }
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| serde_json::from_str(l).map_err(|e| format!("unexpected docker compose ps output: {e}")))
        .collect()
}

pub fn compute_status(entries: &[PsEntry], port: u16, starting: bool) -> LocalServerStatus {
    let url = local_url(port);
    let server = entries.iter().find(|e| e.service == SERVER_SERVICE);
    let any_up = entries.iter().any(|e| matches!(e.state.as_str(), "running" | "restarting" | "created" | "paused"));
    match server {
        Some(s) if s.state == "running" && s.health == "healthy" => LocalServerStatus::Running { url, port },
        _ if starting => LocalServerStatus::Starting { url, port },
        _ if !any_up => LocalServerStatus::Stopped { port },
        Some(s) if s.state == "running" && s.health == "unhealthy" => {
            LocalServerStatus::Unhealthy { url, port, detail: Some("The server's healthcheck fails".into()) }
        }
        Some(s) if s.state == "running" || s.state == "created" => LocalServerStatus::Starting { url, port },
        Some(s) if s.state == "restarting" => LocalServerStatus::Unhealthy { url, port, detail: Some("The server keeps restarting".into()) },
        Some(s) if s.state == "paused" => LocalServerStatus::Unhealthy { url, port, detail: Some("The server container is paused".into()) },
        Some(s) => LocalServerStatus::Unhealthy { url, port, detail: Some(format!("The server stopped (exit code {})", s.exit_code)) },
        None => LocalServerStatus::Unhealthy { url, port, detail: Some("The server container is missing".into()) },
    }
}

pub(super) fn http_client() -> CommandResult<reqwest::Client> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .map_err(|e| CommandError::network(e.to_string()))
}

async fn get_json(client: &reqwest::Client, url: &str) -> Option<serde_json::Value> {
    let res = client.get(url).header(reqwest::header::ACCEPT, "application/json").send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let body = res.bytes().await.ok()?;
    if body.len() > 64 * 1024 {
        return None;
    }
    serde_json::from_slice(&body).ok()
}

pub(super) async fn healthy(client: &reqwest::Client, port: u16) -> bool {
    get_json(client, &format!("{}/api/health", local_url(port))).await.is_some_and(|v| v.get("ok") == Some(&serde_json::Value::Bool(true)))
}

pub(super) async fn needs_setup(client: &reqwest::Client, port: u16) -> Option<bool> {
    get_json(client, &format!("{}/api/setup", local_url(port))).await?.get("needsSetup")?.as_bool()
}

pub(super) async fn open_project(dir: &Path) -> Result<(Project, LocalEnv), LocalServerStatus> {
    let Some(docker) = find_docker() else { return Err(LocalServerStatus::DockerMissing) };
    check_engine(&docker).await?;
    match read_env(dir) {
        Ok(Some(env)) => Ok((Project::new(docker, dir.to_path_buf()), env)),
        Ok(None) => Err(LocalServerStatus::NotSetUp),
        Err(e) => Err(LocalServerStatus::Error { message: e.message().to_string() }),
    }
}

pub(super) async fn project_status(project: &Project, env: &LocalEnv, starting: bool) -> LocalServerStatus {
    if !project.dir.join("compose.yml").is_file() {
        return if starting { LocalServerStatus::Starting { url: env.url(), port: env.port } } else { LocalServerStatus::Stopped { port: env.port } };
    }
    match project.compose(&["ps", "--all", "--format", "json"], PS_TIMEOUT).await {
        Ok(o) if o.success => match parse_ps(&o.stdout) {
            Ok(entries) => match compute_status(&entries, env.port, starting) {
                LocalServerStatus::Starting { url, port } if !starting => match http_client() {
                    Ok(client) if healthy(&client, port).await => LocalServerStatus::Running { url, port },
                    _ => LocalServerStatus::Starting { url, port },
                },
                status => status,
            },
            Err(message) => LocalServerStatus::Error { message },
        },
        Ok(o) => LocalServerStatus::Error { message: tail_redacted(&o.stderr, &env.secret_refs()).unwrap_or_else(|| "docker compose ps failed".into()) },
        Err(e) => LocalServerStatus::Error { message: e.message().to_string() },
    }
}
