pub mod claude;
pub mod codex;
pub mod codex_events;
mod driver;
pub mod input;
pub mod mapper;
pub mod policy;

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{mpsc, oneshot};

use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::session::Session;
use crate::types::{AttachmentInput, SendMode};

pub const PROVIDER_CODEX: &str = "codex";

enum Cmd {
    StartTurn { text: String, mode: String, attachments: Vec<AttachmentInput>, reply: oneshot::Sender<RpcResult<u32>> },
    Send { text: String, mode: SendMode, attachments: Vec<AttachmentInput>, reply: oneshot::Sender<RpcResult<(Option<u32>, bool)>> },
    Interrupt { reply: oneshot::Sender<()> },
    Kill { signal: &'static str, reply: oneshot::Sender<()> },
    Suspend { reply: oneshot::Sender<()> },
}

#[derive(Clone)]
pub struct AgentHandle {
    tx: mpsc::UnboundedSender<Cmd>,
}

impl AgentHandle {
    pub async fn start_turn(&self, text: String, mode: &str, attachments: Vec<AttachmentInput>) -> RpcResult<u32> {
        let (reply, rx) = oneshot::channel();
        self.tx.send(Cmd::StartTurn { text, mode: mode.to_string(), attachments, reply }).map_err(|_| gone())?;
        rx.await.map_err(|_| gone())?
    }

    pub async fn send(&self, text: String, mode: SendMode, attachments: Vec<AttachmentInput>) -> RpcResult<(Option<u32>, bool)> {
        let (reply, rx) = oneshot::channel();
        self.tx.send(Cmd::Send { text, mode, attachments, reply }).map_err(|_| gone())?;
        rx.await.map_err(|_| gone())?
    }

    pub async fn interrupt(&self, _reason: Option<String>) {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(Cmd::Interrupt { reply }).is_ok() {
            let _ = rx.await;
        }
    }

    pub async fn kill(&self, signal: &'static str) {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(Cmd::Kill { signal, reply }).is_ok() {
            let _ = rx.await;
        }
    }

    pub async fn suspend(&self) {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(Cmd::Suspend { reply }).is_ok() {
            let _ = tokio::time::timeout(Duration::from_secs(15), rx).await;
        }
    }
}

fn gone() -> RpcError {
    RpcError::invalid_state(ErrorReason::SessionExited, "The session has exited")
}

pub fn create(d: Arc<Daemon>, s: Arc<Session>, spawn_now: bool) -> RpcResult<AgentHandle> {
    let provider = s.lock().private.agent_spec.as_ref().and_then(|a| a.provider.clone());
    if provider.as_deref() == Some(PROVIDER_CODEX) {
        return codex::create(d, s, spawn_now);
    }
    claude::create(d, s, spawn_now)
}

pub fn kill_stale_process(pid: u32) {
    #[cfg(target_os = "linux")]
    {
        let cmdline = std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
        let text = String::from_utf8_lossy(&cmdline);
        if text.contains("stream-json") && text.contains("mcp__hive5_core__approve") {
            signal_group(pid, "TERM");
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = pid;
}

fn signal_group(pid: u32, sig: &str) {
    #[cfg(unix)]
    {
        use nix::sys::signal::{killpg, Signal};
        let s = match sig {
            "KILL" => Signal::SIGKILL,
            "INT" => Signal::SIGINT,
            _ => Signal::SIGTERM,
        };
        if let Ok(raw) = i32::try_from(pid) {
            let _ = killpg(nix::unistd::Pid::from_raw(raw), s);
        }
    }
    #[cfg(not(unix))]
    let _ = (pid, sig);
}
