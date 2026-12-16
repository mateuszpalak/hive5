use std::collections::HashSet;
use std::future::Future;
use std::path::PathBuf;
use std::process::ExitStatus;
use std::time::{Duration, Instant};

use tokio::io::AsyncReadExt;
use tokio::process::{ChildStdout, Command};
use tokio::sync::{mpsc, watch};

use super::herdr_live::{paint, Cmd, LiveEvent};
use super::{CheckError, ExportCandidate, ExternalWorkspace, ImportHub, ImportSnapshot, LocalSession, Probe};
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError};
use crate::session::DetachReason;

pub fn clean(s: &str, max: usize) -> String {
    let flat: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    crate::util::truncate_chars(flat.trim(), max)
}

pub(crate) fn plain_line(l: &str) -> String {
    l.chars().map(|c| if c.is_control() && c != '\t' { ' ' } else { c }).collect::<String>().trim_end().to_string()
}

pub(crate) fn last_lines(rows: &[String], lines: usize) -> String {
    let skip = rows.len().saturating_sub(lines);
    rows[skip..].join("\n")
}

pub(crate) fn configured_path(configured: Option<&str>) -> Option<PathBuf> {
    configured.map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from)
}

pub(crate) fn plain_version(v: &str) -> bool {
    v.chars().all(|c| c.is_ascii_alphanumeric() || ".-+".contains(c))
}

pub(crate) fn retain_alive<'a>(exported: &mut HashSet<String>, sessions: impl IntoIterator<Item = &'a ExportCandidate>) -> HashSet<&'a str> {
    let alive: HashSet<&str> = sessions.into_iter().map(|s| s.id.as_str()).collect();
    exported.retain(|id| alive.contains(id.as_str()));
    alive
}

pub fn check_message(tool: &str, e: CheckError) -> String {
    match e {
        CheckError::ImportOff => format!("Showing {tool} sessions is turned off on this device"),
        CheckError::BadId => format!("Invalid {tool} session id"),
        CheckError::Gone => format!("No such {tool} session (it may have ended)"),
    }
}

pub(crate) fn check_error(tool: &str, e: CheckError) -> RpcError {
    let message = check_message(tool, e);
    match e {
        CheckError::ImportOff => RpcError::invalid_state(ErrorReason::HerdrUnavailable, message),
        CheckError::BadId => RpcError::invalid_params(message),
        CheckError::Gone => RpcError::not_found(ErrorReason::SessionNotFound, message),
    }
}

#[derive(Debug, Clone)]
pub struct AttachCommand {
    pub exe: PathBuf,
    pub socket: PathBuf,
    pub state_dir: PathBuf,
}

impl AttachCommand {
    pub(crate) fn of(d: &Daemon) -> Self {
        Self { exe: d.self_exe.clone(), socket: d.paths.socket.clone(), state_dir: d.paths.state.clone() }
    }

    pub fn argv(&self, session_id: &str) -> Vec<String> {
        vec![self.exe.to_string_lossy().into_owned(), "attach".into(), session_id.to_string(), "--control".into()]
    }

    pub fn argv_with_paths(&self, session_id: &str) -> Vec<String> {
        vec![
            self.exe.to_string_lossy().into_owned(),
            "--socket".into(),
            self.socket.to_string_lossy().into_owned(),
            "--state-dir".into(),
            self.state_dir.to_string_lossy().into_owned(),
            "attach".into(),
            session_id.to_string(),
            "--control".into(),
        ]
    }

    pub(crate) fn env(&self) -> serde_json::Value {
        serde_json::json!({
            "HIVE5_CORE_SOCKET": self.socket.to_string_lossy(),
            "HIVE5_CORE_STATE_DIR": self.state_dir.to_string_lossy(),
        })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Status {
    pub reachable: bool,
    pub version: Option<String>,
    pub error: Option<String>,
}

impl Status {
    pub(crate) fn down(error: String) -> Self {
        Self { reachable: false, version: None, error: Some(error) }
    }
}

#[derive(Debug, Default)]
pub(crate) struct CliState {
    pub program: Option<PathBuf>,
    pub status: Status,
    probed_at: Option<Instant>,
}

type Answer = Result<serde_json::Value, String>;

impl CliState {
    pub async fn probe<F, Fut>(&mut self, found: Option<PathBuf>, not_found: fn() -> String, every: Duration, check: F) -> Probe
    where
        F: FnOnce(PathBuf, bool, Status) -> Fut,
        Fut: Future<Output = Status>,
    {
        let changed = found != self.program;
        self.program = found;
        let Some(program) = self.program.clone() else {
            self.status = Status::down(not_found());
            return Probe { found: false, error: self.status.error.clone() };
        };
        if changed || !self.status.reachable || self.probed_at.is_none_or(|t| t.elapsed() >= every) {
            self.status = check(program, changed, self.status.clone()).await;
            self.probed_at = Some(Instant::now());
        }
        Probe { found: true, error: self.status.error.clone() }
    }

    pub async fn list<F, Fut>(
        &mut self,
        not_found: fn() -> String,
        fetch: F,
        map: impl FnOnce(&serde_json::Value, &serde_json::Value) -> Vec<LocalSession>,
    ) -> ImportSnapshot
    where
        F: FnOnce(PathBuf) -> Fut,
        Fut: Future<Output = (Answer, Answer)>,
    {
        let Some(program) = self.program.clone().filter(|_| self.status.reachable) else {
            return ImportSnapshot { available: false, sessions: Vec::new(), error: self.status.error.clone().or_else(|| Some(not_found())) };
        };
        match fetch(program).await {
            (Ok(a), Ok(b)) => ImportSnapshot { available: true, sessions: map(&a, &b), error: None },
            (Err(e), _) | (_, Err(e)) => {
                self.status.reachable = false;
                self.status.error = Some(e.clone());
                ImportSnapshot { available: false, sessions: Vec::new(), error: Some(e) }
            }
        }
    }
}

pub(crate) async fn run_cli<T, F, Fut>(mut cmd: Command, tool: &str, timeout: Duration, read: F) -> Result<(T, ExitStatus), String>
where
    F: FnOnce(ChildStdout) -> Fut,
    Fut: Future<Output = Result<T, String>>,
{
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start the {tool} CLI: {e}"))?;
    let stdout = child.stdout.take().ok_or_else(|| format!("The {tool} CLI has no output"))?;
    let run = async {
        let out = read(stdout).await?;
        let status = child.wait().await.map_err(|e| format!("The {tool} CLI failed: {e}"))?;
        Ok::<_, String>((out, status))
    };
    tokio::time::timeout(timeout, run).await.map_err(|_| format!("The {tool} CLI did not answer in time"))?
}

pub(crate) async fn read_bounded(mut stdout: ChildStdout, tool: &str, max: usize) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    (&mut stdout).take(max as u64 + 1).read_to_end(&mut buf).await.map_err(|e| format!("Reading the {tool} CLI failed: {e}"))?;
    if buf.len() > max {
        return Err(format!("The {tool} CLI printed too much; the answer was ignored"));
    }
    Ok(buf)
}

pub(crate) async fn wait_next(tick: Duration, wake: &mut watch::Receiver<u64>, stop: &mut watch::Receiver<bool>) -> bool {
    tokio::select! {
        () = tokio::time::sleep(tick) => true,
        _ = wake.changed() => true,
        _ = stop.changed() => !*stop.borrow(),
    }
}

pub(crate) async fn run_import<W: ExternalWorkspace>(
    d: &Daemon,
    hub: &ImportHub,
    mut w: W,
    no_export_label: &str,
    tick: Duration,
    version: fn(&W) -> Option<String>,
) {
    let mut stop = d.shutdown_signal();
    let mut wake = hub.wake_signal();
    loop {
        let settings = hub.settings();
        if settings.any() {
            let out = super::pass(&mut w, settings, || super::candidates(&d.list(None, None, None, false), no_export_label)).await;
            hub.record(out.snapshot, version(&w), out.error);
        }
        if !wait_next(tick, &mut wake, &mut stop).await {
            break;
        }
    }
}

pub(crate) enum Flow {
    Go,
    Stop(Option<DetachReason>),
}

pub(crate) trait Screen: Send {
    fn text(&self) -> &str;

    fn changed(&self, last: Option<&Self>) -> bool;
}

impl Screen for String {
    fn text(&self) -> &str {
        self
    }

    fn changed(&self, last: Option<&Self>) -> bool {
        last != Some(self)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LiveError {
    Gone,
    Other(String),
}

impl LiveError {
    pub fn into_message(self, gone: &str) -> String {
        match self {
            Self::Gone => gone.to_string(),
            Self::Other(e) => e,
        }
    }
}

impl From<String> for LiveError {
    fn from(e: String) -> Self {
        Self::Other(e)
    }
}

pub(crate) trait Polled: Send {
    type Screen: Screen;

    fn read(&self) -> impl Future<Output = Result<Self::Screen, LiveError>> + Send;

    fn input(&self, bytes: Vec<u8>, cmds: &mut mpsc::UnboundedReceiver<Cmd>) -> impl Future<Output = Flow> + Send;
}

pub(crate) async fn poll_loop<P: Polled>(
    p: P,
    first: Option<P::Screen>,
    mut cmds: mpsc::UnboundedReceiver<Cmd>,
    out: mpsc::UnboundedSender<LiveEvent>,
    every: Duration,
    max_failures: u32,
) -> Option<DetachReason> {
    let mut last: Option<P::Screen> = None;
    if let Some(f) = first {
        if out.send(LiveEvent::Output(paint(f.text()))).is_err() {
            return None;
        }
        last = Some(f);
    }
    let mut tick = tokio::time::interval(every);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tick.tick().await;
    let mut failures = 0u32;
    loop {
        tokio::select! {
            c = cmds.recv() => match c {
                Some(Cmd::Input(b)) => {
                    if let Flow::Stop(reason) = p.input(b, &mut cmds).await {
                        return reason;
                    }
                    tick.reset_immediately();
                }
                Some(Cmd::Resize(..)) => {}
                Some(Cmd::Close) | None => return None,
            },
            _ = tick.tick() => match p.read().await {
                Ok(now) => {
                    failures = 0;
                    if now.changed(last.as_ref()) {
                        if out.send(LiveEvent::Output(paint(now.text()))).is_err() {
                            return None;
                        }
                        last = Some(now);
                    }
                }
                Err(LiveError::Gone) => return Some(DetachReason::Exited),
                Err(LiveError::Other(_)) => {
                    failures += 1;
                    if failures >= max_failures {
                        return Some(DetachReason::Lost);
                    }
                }
            },
        }
    }
}
