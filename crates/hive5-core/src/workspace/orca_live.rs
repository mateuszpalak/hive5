use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;

use super::herdr_live::{paint, Cmd, LiveAttach, LiveEvent, LiveHub, LiveMode};
use super::orca::{self, OrcaEnv};
use super::{CheckError, ImportHub};
use crate::error::{ErrorReason, RpcError};
use crate::session::DetachReason;

pub const POLL_EVERY: Duration = Duration::from_millis(500);
const MAX_READ_FAILURES: u32 = 20;
const SCREEN_LINES: u32 = 400;

pub trait OrcaTerminal: Send + Sync + 'static {
    fn screen(&self, handle: &str) -> impl std::future::Future<Output = Result<String, String>> + Send;
    fn send(&self, handle: &str, text: &str) -> impl std::future::Future<Output = Result<(), String>> + Send;
}

pub struct Cli(pub PathBuf);

impl OrcaTerminal for Cli {
    async fn screen(&self, handle: &str) -> Result<String, String> {
        let r = orca::call(&self.0, &["terminal", "read", "--terminal", handle, "--screen"]).await?;
        if r.pointer("/terminal/status").and_then(Value::as_str) == Some("exited") {
            return Err(GONE.into());
        }
        Ok(orca::screen_text(&r, SCREEN_LINES))
    }

    async fn send(&self, handle: &str, text: &str) -> Result<(), String> {
        let arg = format!("--text={text}");
        let r = orca::call(&self.0, &["terminal", "send", "--terminal", handle, &arg]).await?;
        if r.pointer("/send/accepted").and_then(Value::as_bool) == Some(false) {
            return Err("Orca did not accept the keys".into());
        }
        Ok(())
    }
}

const GONE: &str = "The Orca terminal is gone";

pub fn keys_text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).chars().filter(|c| *c != '\0').collect()
}

fn check_error(e: CheckError) -> RpcError {
    let message = orca::check_message(e);
    match e {
        CheckError::ImportOff => RpcError::invalid_state(ErrorReason::HerdrUnavailable, message),
        CheckError::BadId => RpcError::invalid_params(message),
        CheckError::Gone => RpcError::not_found(ErrorReason::SessionNotFound, message),
    }
}

pub async fn attach(
    live: &Arc<LiveHub>,
    hub: &ImportHub,
    env: &OrcaEnv,
    session_id: &str,
    mode: LiveMode,
    owner: &str,
) -> Result<(LiveAttach, mpsc::UnboundedReceiver<LiveEvent>), RpcError> {
    hub.check(session_id, |i| orca::parse_local_id(i).is_some()).map_err(check_error)?;
    let handle = orca::parse_local_id(session_id).ok_or_else(|| check_error(CheckError::BadId))?.to_string();
    let program = env.locate().ok_or_else(|| RpcError::invalid_state(ErrorReason::HerdrUnavailable, orca::not_found_message()))?;
    attach_to(live, Arc::new(Cli(program)), session_id, handle, mode, owner).await
}

pub async fn attach_to<T: OrcaTerminal>(
    live: &Arc<LiveHub>,
    term: Arc<T>,
    session_id: &str,
    handle: String,
    mode: LiveMode,
    owner: &str,
) -> Result<(LiveAttach, mpsc::UnboundedReceiver<LiveEvent>), RpcError> {
    let first = term.screen(&handle).await.map_err(|e| {
        if e == GONE {
            RpcError::not_found(ErrorReason::SessionNotFound, e)
        } else {
            RpcError::invalid_state(ErrorReason::HerdrUnavailable, e)
        }
    })?;
    live.attach_polled(session_id, mode, owner, move |cmds, out| run(term, handle, Some(first), cmds, out, POLL_EVERY))
}

pub(crate) async fn run<T: OrcaTerminal>(
    term: Arc<T>,
    handle: String,
    first: Option<String>,
    mut cmds: mpsc::UnboundedReceiver<Cmd>,
    out: mpsc::UnboundedSender<LiveEvent>,
    every: Duration,
) -> Option<DetachReason> {
    let mut last: Option<String> = None;
    if let Some(f) = first {
        if out.send(LiveEvent::Output(paint(&f))).is_err() {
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
                Some(Cmd::Input(mut b)) => {
                    let mut close = false;
                    while let Ok(next) = cmds.try_recv() {
                        match next {
                            Cmd::Input(more) => b.extend(more),
                            Cmd::Resize(..) => {}
                            Cmd::Close => {
                                close = true;
                                break;
                            }
                        }
                    }
                    let text = keys_text(&b);
                    if !text.is_empty() {
                        if let Err(e) = term.send(&handle, &text).await {
                            if e == GONE {
                                return Some(DetachReason::Exited);
                            }
                            tracing::debug!(error = %e, "orca terminal send");
                        }
                    }
                    if close {
                        return None;
                    }
                    tick.reset_immediately();
                }
                Some(Cmd::Resize(..)) => {}
                Some(Cmd::Close) | None => return None,
            },
            _ = tick.tick() => match term.screen(&handle).await {
                Ok(now) => {
                    failures = 0;
                    if last.as_deref() != Some(now.as_str()) {
                        if out.send(LiveEvent::Output(paint(&now))).is_err() {
                            return None;
                        }
                        last = Some(now);
                    }
                }
                Err(e) if e == GONE => return Some(DetachReason::Exited),
                Err(_) => {
                    failures += 1;
                    if failures >= MAX_READ_FAILURES {
                        return Some(DetachReason::Lost);
                    }
                }
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct Fake {
        screen: Mutex<String>,
        sent: Mutex<Vec<String>>,
        gone: Mutex<bool>,
    }

    impl Fake {
        fn new(screen: &str) -> Arc<Self> {
            Arc::new(Self { screen: Mutex::new(screen.into()), sent: Mutex::default(), gone: Mutex::new(false) })
        }
    }

    impl OrcaTerminal for Fake {
        async fn screen(&self, handle: &str) -> Result<String, String> {
            assert_eq!(handle, "term_1");
            if *self.gone.lock().unwrap() {
                return Err(GONE.into());
            }
            Ok(self.screen.lock().unwrap().clone())
        }
        async fn send(&self, _handle: &str, text: &str) -> Result<(), String> {
            self.sent.lock().unwrap().push(text.to_string());
            self.screen.lock().unwrap().push_str(text.trim_end_matches('\r'));
            Ok(())
        }
    }

    #[tokio::test]
    async fn polls_the_screen_sends_keys_and_ends_with_the_terminal() {
        let fake = Fake::new("> ");
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(run(fake.clone(), "term_1".into(), Some("> ".into()), cmd_rx, out_tx, Duration::from_millis(10)));
        assert_eq!(out_rx.recv().await, Some(LiveEvent::Output(paint("> "))));
        cmd_tx.send(Cmd::Input(b"yes".to_vec())).unwrap();
        cmd_tx.send(Cmd::Input(b"\r".to_vec())).unwrap();
        assert_eq!(out_rx.recv().await, Some(LiveEvent::Output(paint("> yes"))));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(out_rx.try_recv().is_err());
        *fake.gone.lock().unwrap() = true;
        assert_eq!(task.await.unwrap(), Some(DetachReason::Exited));
        let sent = fake.sent.lock().unwrap().clone();
        assert_eq!(sent.concat(), "yes\r", "every key once and in order: {sent:?}");
    }

    #[tokio::test]
    async fn the_hub_keeps_the_rules_for_orca_views() {
        let live = Arc::new(LiveHub::default());
        let fake = Fake::new("$ ");
        let (watch, mut rx) = attach_to(&live, fake.clone(), "orca:local:term_1", "term_1".into(), LiveMode::Observe, "runner").await.unwrap();
        assert_eq!((watch.flavor, watch.resizable, watch.cols), (crate::herdr::Flavor::Legacy, false, None));
        assert_eq!(rx.recv().await, Some(LiveEvent::Output(paint("$ "))));
        let err = live.input("runner", &watch.attachment_id, b"ls\r".to_vec()).unwrap_err();
        assert_eq!(err.reason, ErrorReason::NotController, "a watch-only view never types");
        assert_eq!(live.resize("runner", &watch.attachment_id, 80, 24), Ok(false));
        assert!(live.input("someone-else", &watch.attachment_id, b"x".to_vec()).is_err());

        let (ctl, _rx2) = attach_to(&live, fake.clone(), "orca:local:term_1", "term_1".into(), LiveMode::Control, "runner").await.unwrap();
        live.input("runner", &ctl.attachment_id, b"ls\r".to_vec()).unwrap();
        let too_big = vec![b'a'; crate::herdr_live::MAX_INPUT_BYTES + 1];
        assert!(live.input("runner", &ctl.attachment_id, too_big).is_err());
        assert_eq!(live.close_source("herdr:"), 0);
        assert_eq!(live.close_source("orca:"), 2);
        assert_eq!(rx.recv().await, Some(LiveEvent::Ended(DetachReason::Removed)));
        assert_eq!(live.count(), 0);
    }

    #[tokio::test]
    async fn a_gone_terminal_fails_the_attach() {
        let live = Arc::new(LiveHub::default());
        let fake = Fake::new("");
        *fake.gone.lock().unwrap() = true;
        let err = attach_to(&live, fake, "orca:local:term_1", "term_1".into(), LiveMode::Observe, "runner").await.unwrap_err();
        assert_eq!(err.reason, ErrorReason::SessionNotFound);
        assert_eq!(live.count(), 0);
    }

    #[test]
    fn keys_lose_nul_bytes_only() {
        assert_eq!(keys_text(b"a\0b\x1b[A\r\x03"), "ab\x1b[A\r\x03");
        assert_eq!(keys_text("żółw".as_bytes()), "żółw");
    }

    #[tokio::test]
    async fn the_import_decides_which_terminal_may_be_viewed() {
        let live = Arc::new(LiveHub::default());
        let hub = ImportHub::new("orca");
        let env = OrcaEnv::default();
        let off = attach(&live, &hub, &env, "orca:local:term_1", LiveMode::Control, "runner").await.unwrap_err();
        assert!(off.message.contains("turned off"), "{}", off.message);
        hub.set_settings(super::super::IntegrationSettings { export: false, import: true });
        let gone = attach(&live, &hub, &env, "orca:local:term_1", LiveMode::Control, "runner").await.unwrap_err();
        assert_eq!(gone.reason, ErrorReason::SessionNotFound);
        let bad = attach(&live, &hub, &env, "orca:local:--text", LiveMode::Control, "runner").await.unwrap_err();
        assert!(bad.message.contains("Invalid"), "{}", bad.message);
    }
}
