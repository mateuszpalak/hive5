use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader, Lines};
use tokio::time::Instant;

use super::{COMPOSE_YML, MAX_OUTPUT, OUTPUT_GRACE, PROBE_TIMEOUT, PROJECT};
use crate::error::{CommandError, CommandResult};
use crate::ipc::LocalServerStatus;

fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

fn home_dir() -> Option<PathBuf> {
    env_nonempty("HOME").or_else(|| env_nonempty("USERPROFILE")).map(PathBuf::from)
}

pub(crate) fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> =
        std::env::var_os("PATH").map(|p| std::env::split_paths(&p).filter(|d| !d.as_os_str().is_empty()).collect()).unwrap_or_default();
    let mut extra: Vec<PathBuf> = Vec::new();
    if let Some(h) = home_dir() {
        extra.extend([h.join(".docker").join("bin"), h.join(".orbstack").join("bin"), h.join(".rd").join("bin"), h.join(".local").join("bin")]);
    }
    if cfg!(target_os = "macos") {
        extra.extend(
            ["/opt/homebrew/bin", "/Applications/Docker.app/Contents/Resources/bin", "/Applications/OrbStack.app/Contents/MacOS/xbin", "/opt/podman/bin"]
                .map(PathBuf::from),
        );
    }
    if cfg!(unix) {
        extra.extend(["/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    }
    if cfg!(windows) {
        let pf = env_nonempty("ProgramFiles").unwrap_or_else(|| r"C:\Program Files".into());
        extra.push(Path::new(&pf).join("Docker").join("Docker").join("resources").join("bin"));
        extra.push(Path::new(&pf).join("RedHat").join("Podman"));
    }
    for d in extra {
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    dirs
}

pub fn find_docker() -> Option<PathBuf> {
    if let Some(p) = env_nonempty("HIVE_DOCKER_BIN").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(p);
    }
    let dirs = search_dirs();
    let exts: &[&str] = if cfg!(windows) { &[".exe", ""] } else { &[""] };
    ["docker", "podman"].iter().find_map(|name| dirs.iter().flat_map(|d| exts.iter().map(move |e| d.join(format!("{name}{e}")))).find(|p| p.is_file()))
}

#[derive(Debug)]
pub(super) struct Output {
    pub(super) success: bool,
    pub(super) stdout: String,
    pub(super) stderr: String,
}

pub(super) fn interpolated_vars(compose: &str) -> Vec<String> {
    let mut vars: Vec<String> = Vec::new();
    let mut rest = compose;
    while let Some(i) = rest.find("${") {
        rest = &rest[i + 2..];
        let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
        if !name.is_empty() && !vars.contains(&name) {
            vars.push(name);
        }
    }
    vars
}

async fn read_bounded<R: AsyncRead + Unpin>(reader: Option<R>) -> Vec<u8> {
    let Some(mut reader) = reader else { return Vec::new() };
    let mut buf = Vec::new();
    let _ = (&mut reader).take(MAX_OUTPUT).read_to_end(&mut buf).await;
    let _ = tokio::io::copy(&mut reader, &mut tokio::io::sink()).await;
    buf
}

pub(super) struct Limits {
    pub(super) total: Duration,
    pub(super) idle: Option<Duration>,
}

impl Limits {
    pub(super) fn total(total: Duration) -> Self {
        Self { total, idle: None }
    }
}

fn command(bin: &Path, args: &[OsString]) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if let Ok(path) = std::env::join_paths(search_dirs()) {
        cmd.env("PATH", path);
    }
    for var in interpolated_vars(COMPOSE_YML) {
        cmd.env_remove(var);
    }
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("COMPOSE_") {
            cmd.env_remove(key);
        }
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

async fn next_line<R: AsyncBufRead + Unpin>(lines: &mut Option<Lines<R>>) -> Option<String> {
    match lines {
        Some(l) => l.next_line().await.ok().flatten(),
        None => std::future::pending().await,
    }
}

fn push_bounded(buf: &mut String, line: &str) {
    if (buf.len() as u64) < MAX_OUTPUT {
        buf.push_str(line);
        buf.push('\n');
    }
}

fn describe(args: &[OsString]) -> String {
    args.iter().take(2).map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>().join(" ")
}

pub(super) async fn run(bin: &Path, args: &[OsString], timeout: Duration) -> CommandResult<Output> {
    run_observed(bin, args, &Limits::total(timeout), &mut |_| {}).await
}

pub(super) async fn run_observed(bin: &Path, args: &[OsString], limits: &Limits, on_line: &mut (dyn FnMut(&str) + Send)) -> CommandResult<Output> {
    let mut child = command(bin, args).spawn().map_err(|e| CommandError::io(format!("could not run {}: {e}", bin.display())))?;
    let stdout_task = tokio::spawn(read_bounded(child.stdout.take()));
    let mut lines = child.stderr.take().map(|s| BufReader::new(s).lines());
    let mut stderr = String::new();
    let deadline = Instant::now() + limits.total;
    let mut last_output = Instant::now();
    let waited = loop {
        let wake = limits.idle.map_or(deadline, |idle| (last_output + idle).min(deadline));
        tokio::select! {
            line = next_line(&mut lines) => match line {
                Some(line) => {
                    last_output = Instant::now();
                    on_line(&line);
                    push_bounded(&mut stderr, &line);
                }
                None => lines = None,
            },
            status = child.wait() => break Ok(status),
            () = tokio::time::sleep_until(wake) => break Err(Instant::now() < deadline),
        }
    };
    let status = match waited {
        Ok(status) => status.map_err(|e| CommandError::io(e.to_string()))?,
        Err(stalled) => {
            let _ = child.kill().await;
            stdout_task.abort();
            let what = describe(args);
            return Err(CommandError::timeout(if stalled {
                format!("docker {what} stopped reporting progress for {} s", limits.idle.unwrap_or_default().as_secs())
            } else {
                format!("docker {what} did not finish within {} s", limits.total.as_secs())
            }));
        }
    };
    let _ = tokio::time::timeout(OUTPUT_GRACE, async {
        while let Some(line) = next_line(&mut lines).await {
            on_line(&line);
            push_bounded(&mut stderr, &line);
        }
    })
    .await;
    let stdout = match tokio::time::timeout(OUTPUT_GRACE, stdout_task).await {
        Ok(Ok(out)) => out,
        _ => Vec::new(),
    };
    Ok(Output { success: status.success(), stdout: String::from_utf8_lossy(&stdout).into_owned(), stderr })
}

pub(super) fn tail_redacted(text: &str, secrets: &[&str]) -> Option<String> {
    let mut clean = text.to_string();
    for s in secrets.iter().filter(|s| s.len() >= 8) {
        clean = clean.replace(s, "***");
    }
    let lines: Vec<&str> = clean.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let tail = lines[lines.len().saturating_sub(3)..].join("\n");
    if tail.is_empty() {
        return None;
    }
    let skip = tail.chars().count().saturating_sub(600);
    Some(tail.chars().skip(skip).collect())
}

pub struct Project {
    pub docker: PathBuf,
    pub dir: PathBuf,
    pub name: String,
}

impl Project {
    pub fn new(docker: PathBuf, dir: PathBuf) -> Self {
        Self { docker, dir, name: PROJECT.into() }
    }

    fn compose_args(&self, rest: &[&str]) -> Vec<OsString> {
        let mut args: Vec<OsString> = vec!["compose".into(), "-p".into(), self.name.clone().into(), "--project-directory".into(), self.dir.clone().into()];
        args.push("-f".into());
        args.push(self.dir.join("compose.yml").into());
        args.extend(rest.iter().map(OsString::from));
        args
    }

    pub(super) async fn compose(&self, rest: &[&str], timeout: Duration) -> CommandResult<Output> {
        run(&self.docker, &self.compose_args(rest), timeout).await
    }

    pub(super) async fn compose_observed(&self, rest: &[&str], limits: &Limits, on_line: &mut (dyn FnMut(&str) + Send)) -> CommandResult<Output> {
        run_observed(&self.docker, &self.compose_args(rest), limits, on_line).await
    }
}

pub(super) async fn check_engine(docker: &Path) -> Result<(), LocalServerStatus> {
    match run(docker, &["compose".into(), "version".into()], PROBE_TIMEOUT).await {
        Ok(o) if o.success => {}
        Ok(_) => return Err(LocalServerStatus::ComposeMissing),
        Err(e) => return Err(LocalServerStatus::Error { message: e.message().to_string() }),
    }
    match run(docker, &["info".into(), "--format".into(), "{{.ServerVersion}}".into()], PROBE_TIMEOUT).await {
        Ok(o) if o.success => Ok(()),
        Ok(o) => Err(LocalServerStatus::DockerNotRunning { detail: tail_redacted(&o.stderr, &[]) }),
        Err(e) => Err(LocalServerStatus::DockerNotRunning { detail: Some(e.message().to_string()) }),
    }
}
