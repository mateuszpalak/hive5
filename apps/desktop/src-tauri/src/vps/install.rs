use std::ffi::OsString;
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

use super::{
    bound_line, classify_ssh, command, kill_tree, redact, ssh_args, ssh_bin, vps_err, InstallPlan, Target, EXIT_INSTALLER_UNAVAILABLE, EXIT_SUDO_PASSWORD,
    EXIT_TAILSCALE_FAILED, EXIT_TOKEN_REJECTED, INSTALL_TIMEOUT, MARKER, MAX_LINE, MAX_LINES, TAIL_LINES,
};
use crate::error::{CommandError, CommandResult, VpsErrorCode};
use crate::ipc::{VpsInstallArgs, VpsInstallResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallStep {
    Connect,
    Check,
    Download,
    Tailscale,
    Runner,
    Server,
    Publish,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stream {
    Stdout,
    Stderr,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum InstallEvent {
    Step { install_id: String, step: InstallStep },
    Line { install_id: String, stream: Stream, text: String },
}

fn runner_line_unavailable(line: &str) -> bool {
    (line.starts_with("hive5: could not read ") && line.contains("/download/core/")) || line.starts_with("hive5: download failed: ")
}

fn runner_line_step(line: &str) -> Option<InstallStep> {
    (line.starts_with("Hive5: joined the tailnet") || line.starts_with("Hive5: this machine is in a tailnet already")).then_some(InstallStep::Runner)
}

fn parse_marker(line: &str) -> Option<Result<InstallStep, VpsErrorCode>> {
    let rest = line.strip_prefix(MARKER)?;
    Some(match rest {
        "step:check" => Ok(InstallStep::Check),
        "step:download" => Ok(InstallStep::Download),
        "step:tailscale" => Ok(InstallStep::Tailscale),
        "step:runner" => Ok(InstallStep::Runner),
        "step:server" => Ok(InstallStep::Server),
        "step:publish" => Ok(InstallStep::Publish),
        "step:done" => Ok(InstallStep::Done),
        "error:sudoPasswordRequired" => Err(VpsErrorCode::SudoPasswordRequired),
        "error:sudoMissing" => Err(VpsErrorCode::SudoMissing),
        "error:curlMissing" => Err(VpsErrorCode::CurlMissing),
        "error:installerUnavailable" => Err(VpsErrorCode::InstallerUnavailable),
        "error:dockerMissing" => Err(VpsErrorCode::DockerMissing),
        "error:tailscaleUnavailable" => Err(VpsErrorCode::TailscaleUnavailable),
        "error:tailscaleHttpsDisabled" => Err(VpsErrorCode::TailscaleHttpsDisabled),
        "error:tailscaleServeBusy" => Err(VpsErrorCode::TailscaleServeBusy),
        "error:tailscaleServeFailed" => Err(VpsErrorCode::TailscaleServeFailed),
        _ => return None,
    })
}

pub fn install_failure(code: Option<i32>, marker: Option<VpsErrorCode>, stderr_tail: &str, all_tail: &str) -> CommandError {
    let lower = stderr_tail.to_ascii_lowercase();
    let detail = if all_tail.is_empty() { "no output".to_string() } else { all_tail.to_string() };
    if let Some(m) = marker {
        return vps_err(m, detail);
    }
    if ["a password is required", "a terminal is required", "interactive authentication is required"].iter().any(|p| lower.contains(p)) {
        return vps_err(VpsErrorCode::SudoPasswordRequired, detail);
    }
    match code {
        Some(EXIT_SUDO_PASSWORD) => vps_err(VpsErrorCode::SudoPasswordRequired, detail),
        Some(EXIT_INSTALLER_UNAVAILABLE) => vps_err(VpsErrorCode::InstallerUnavailable, detail),
        Some(EXIT_TOKEN_REJECTED) => vps_err(VpsErrorCode::PairingTokenRejected, detail),
        Some(EXIT_TAILSCALE_FAILED) => vps_err(VpsErrorCode::TailscaleJoinFailed, detail),
        Some(255) => vps_err(classify_ssh(stderr_tail), detail),
        Some(c) => vps_err(VpsErrorCode::InstallFailed, format!("the installer exited with code {c}: {detail}")),
        None => vps_err(VpsErrorCode::InstallFailed, format!("the installer was stopped by a signal: {detail}")),
    }
}

#[derive(Default)]
pub struct VpsManager {
    current: std::sync::Mutex<Option<(String, Arc<tokio::sync::Notify>)>>,
}

pub(crate) struct Running<'a>(&'a VpsManager);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        if let Ok(mut c) = self.0.current.lock() {
            *c = None;
        }
    }
}

impl VpsManager {
    pub(crate) fn begin(&self, id: &str) -> CommandResult<(Running<'_>, Arc<tokio::sync::Notify>)> {
        let mut current = self.current.lock().map_err(|_| CommandError::io("install state is poisoned"))?;
        if current.is_some() {
            return Err(vps_err(VpsErrorCode::AlreadyRunning, "another install is still running"));
        }
        let notify = Arc::new(tokio::sync::Notify::new());
        *current = Some((id.to_string(), notify.clone()));
        drop(current);
        Ok((Running(self), notify))
    }

    pub fn cancel(&self, id: &str) -> bool {
        match self.current.lock() {
            Ok(c) => match c.as_ref() {
                Some((running, n)) if running == id => {
                    n.notify_one();
                    true
                }
                _ => false,
            },
            Err(_) => false,
        }
    }
}

pub fn valid_install_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

async fn pump_lines<R: AsyncRead + Unpin>(mut reader: R, stream: Stream, tx: tokio::sync::mpsc::UnboundedSender<(Stream, String)>) {
    let mut pending: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = match reader.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        pending.extend_from_slice(&chunk[..n]);
        while let Some(i) = pending.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = pending.drain(..=i).collect();
            let _ = tx.send((stream, String::from_utf8_lossy(&line).into_owned()));
        }
        if pending.len() > MAX_LINE * 4 {
            let _ = tx.send((stream, String::from_utf8_lossy(&pending).into_owned()));
            pending.clear();
        }
    }
    if !pending.is_empty() {
        let _ = tx.send((stream, String::from_utf8_lossy(&pending).into_owned()));
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn run_install(
    bin: &Path,
    args: &[OsString],
    stdin: Vec<u8>,
    secrets: &[&str],
    install_id: &str,
    cancel: Arc<tokio::sync::Notify>,
    timeout: Duration,
    emit: &(dyn Fn(InstallEvent) + Send + Sync),
) -> CommandResult<VpsInstallResult> {
    run_install_with(bin, args, stdin, secrets, install_id, cancel, timeout, true, emit).await
}

enum End {
    Exited(Option<i32>),
    Cancelled,
    TimedOut,
    WaitFailed(String),
}

#[allow(clippy::too_many_arguments)]
pub async fn run_install_with(
    bin: &Path,
    args: &[OsString],
    stdin: Vec<u8>,
    secrets: &[&str],
    install_id: &str,
    cancel: Arc<tokio::sync::Notify>,
    timeout: Duration,
    runner_lines: bool,
    emit: &(dyn Fn(InstallEvent) + Send + Sync),
) -> CommandResult<VpsInstallResult> {
    emit(InstallEvent::Step { install_id: install_id.into(), step: InstallStep::Connect });
    let mut cmd = command(bin, args);
    cmd.stdin(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| CommandError::io(format!("could not run {}: {e}", bin.display())))?;
    if let Some(mut pipe) = child.stdin.take() {
        tokio::spawn(async move {
            let _ = pipe.write_all(&stdin).await;
        });
    }
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    if let Some(out) = child.stdout.take() {
        tokio::spawn(pump_lines(out, Stream::Stdout, tx.clone()));
    }
    if let Some(err) = child.stderr.take() {
        tokio::spawn(pump_lines(err, Stream::Stderr, tx.clone()));
    }
    drop(tx);

    let mut tail: std::collections::VecDeque<String> = std::collections::VecDeque::new();
    let mut stderr_tail: std::collections::VecDeque<String> = std::collections::VecDeque::new();
    let mut marker_error: Option<VpsErrorCode> = None;
    let mut emitted = 0usize;
    let mut handle = |stream: Stream, raw: String| {
        let line = bound_line(&redact(&raw, secrets));
        match parse_marker(&line) {
            Some(Ok(step)) => emit(InstallEvent::Step { install_id: install_id.into(), step }),
            Some(Err(code)) => marker_error = Some(code),
            None => {
                if line.trim().is_empty() {
                    return;
                }
                if let Some(step) = runner_line_step(&line).filter(|_| runner_lines) {
                    emit(InstallEvent::Step { install_id: install_id.into(), step });
                }
                if runner_lines && runner_line_unavailable(&line) {
                    marker_error = Some(VpsErrorCode::InstallerUnavailable);
                }
                if stream == Stream::Stderr {
                    stderr_tail.push_back(line.clone());
                    if stderr_tail.len() > TAIL_LINES {
                        stderr_tail.pop_front();
                    }
                }
                tail.push_back(line.clone());
                if tail.len() > TAIL_LINES {
                    tail.pop_front();
                }
                if emitted < MAX_LINES {
                    emitted += 1;
                    emit(InstallEvent::Line { install_id: install_id.into(), stream, text: line });
                }
            }
        }
    };

    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);
    let mut open = true;
    let end = loop {
        tokio::select! {
            line = rx.recv(), if open => match line {
                Some((stream, text)) => handle(stream, text),
                None => open = false,
            },
            status = child.wait(), if !open => break match status {
                Ok(s) => End::Exited(s.code()),
                Err(e) => End::WaitFailed(e.to_string()),
            },
            () = cancel.notified() => break End::Cancelled,
            () = &mut deadline => break End::TimedOut,
        }
    };
    match end {
        End::Cancelled | End::TimedOut => {
            kill_tree(&mut child).await;
            while let Ok((stream, text)) = rx.try_recv() {
                handle(stream, text);
            }
            if matches!(end, End::Cancelled) {
                Err(vps_err(VpsErrorCode::Cancelled, "the install was cancelled; the installer on the VPS can be run again safely"))
            } else {
                Err(vps_err(VpsErrorCode::Timeout, format!("the install did not finish within {} minutes", timeout.as_secs() / 60)))
            }
        }
        End::WaitFailed(e) => Err(CommandError::io(e)),
        End::Exited(Some(0)) if marker_error.is_none() => Ok(VpsInstallResult { install_id: install_id.into(), tail: tail.into_iter().collect() }),
        End::Exited(code) => {
            let all: Vec<String> = tail.iter().rev().take(5).rev().cloned().collect();
            let errs: Vec<String> = stderr_tail.into_iter().collect();
            Err(install_failure(code, marker_error, &errs.join("\n"), &all.join("\n")))
        }
    }
}

pub async fn install_runner(
    mgr: &VpsManager,
    host: &str,
    install_id: &str,
    args: VpsInstallArgs,
    app_known_hosts: &Path,
    emit: &(dyn Fn(InstallEvent) + Send + Sync),
) -> CommandResult<VpsInstallResult> {
    if !valid_install_id(install_id) {
        return Err(CommandError::invalid("installId: 1-64 letters, digits, - or _"));
    }
    let target = Target::parse(host)?;
    let plan = InstallPlan::from_args(args)?;
    let bin = ssh_bin()?;
    let ssh = ssh_args(&target, app_known_hosts, &plan.remote_command())?;
    let (_running, cancel) = mgr.begin(install_id)?;
    log::info!("vps: installing the runner on {} (server {})", target.display(), plan.server_url);
    let result = run_install(&bin, &ssh, plan.stdin(), &plan.secrets(), install_id, cancel, INSTALL_TIMEOUT, emit).await;
    match &result {
        Ok(_) => log::info!("vps: runner installed on {}", target.display()),
        Err(e) => log::warn!("vps: install on {} failed: {}", target.display(), redact(e.message(), &plan.secrets())),
    }
    result
}
