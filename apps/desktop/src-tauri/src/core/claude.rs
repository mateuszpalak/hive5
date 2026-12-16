use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::oneshot;

use super::{augmented_path, claude_path};
use crate::error::{CommandError, CommandResult};
use crate::ipc::LocalClaudeStatus;

pub fn parse_claude_status(raw: &str) -> Result<LocalClaudeStatus, String> {
    let v: Value = serde_json::from_str(raw.trim()).map_err(|e| format!("Unexpected response of claude auth status: {e}"))?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    Ok(LocalClaudeStatus {
        installed: true,
        logged_in: v.get("loggedIn").and_then(Value::as_bool).unwrap_or(false),
        email: s("email"),
        plan: s("subscriptionType").or_else(|| s("planTier")),
        organization: s("orgName"),
        auth_method: s("authMethod"),
        ..Default::default()
    })
}

pub async fn claude_status() -> LocalClaudeStatus {
    let Some(bin) = claude_path() else {
        return LocalClaudeStatus {
            error: Some("Claude Code CLI (claude) not found: install it with npm install -g @anthropic-ai/claude-code".into()),
            ..Default::default()
        };
    };
    let path = Some(bin.to_string_lossy().into_owned());
    let run = |args: &'static [&'static str]| {
        let bin = bin.clone();
        async move {
            let mut cmd = tokio::process::Command::new(&bin);
            cmd.args(args).env("PATH", augmented_path()).stdin(std::process::Stdio::null()).kill_on_drop(true);
            tokio::time::timeout(Duration::from_secs(20), cmd.output()).await
        }
    };
    let version = match run(&["--version"]).await {
        Ok(Ok(o)) => String::from_utf8_lossy(&o.stdout).split_whitespace().next().map(String::from),
        _ => None,
    };
    match run(&["auth", "status", "--json"]).await {
        Ok(Ok(out)) => match parse_claude_status(&String::from_utf8_lossy(&out.stdout)) {
            Ok(s) => LocalClaudeStatus { path, version, ..s },
            Err(e) => LocalClaudeStatus { installed: true, path, version, error: Some(e), ..Default::default() },
        },
        Ok(Err(e)) => LocalClaudeStatus { installed: true, path, version, error: Some(e.to_string()), ..Default::default() },
        Err(_) => {
            LocalClaudeStatus { installed: true, path, version, error: Some("claude auth status did not answer within 20 s".into()), ..Default::default() }
        }
    }
}

pub const CLAUDE_LOGIN_ARGS: [&str; 2] = ["auth", "login"];
pub const CLAUDE_LOGIN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
pub const CLAUDE_MISSING: &str = "Claude Code CLI (claude) not found: install it with npm install -g @anthropic-ai/claude-code";
const LOGIN_OUTPUT_TAIL: usize = 4096;

static CLAUDE_LOGIN: std::sync::Mutex<Option<(u64, oneshot::Sender<()>)>> = std::sync::Mutex::new(None);
static CLAUDE_LOGIN_ID: AtomicU64 = AtomicU64::new(0);

pub async fn claude_login() -> CommandResult<()> {
    let bin = claude_path().ok_or_else(|| CommandError::io(CLAUDE_MISSING))?;
    let (tx, rx) = oneshot::channel();
    let id = CLAUDE_LOGIN_ID.fetch_add(1, Ordering::SeqCst);
    {
        let mut slot = CLAUDE_LOGIN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if slot.as_ref().is_some_and(|(_, s)| !s.is_closed()) {
            return Err(CommandError::not_allowed("A Claude login is already running"));
        }
        *slot = Some((id, tx));
    }
    let result = run_claude_login(&bin, CLAUDE_LOGIN_TIMEOUT, rx).await;
    let mut slot = CLAUDE_LOGIN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if slot.as_ref().is_some_and(|(mine, _)| *mine == id) {
        *slot = None;
    }
    result
}

pub fn claude_login_cancel() -> bool {
    let running = CLAUDE_LOGIN.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
    match running {
        Some((_, tx)) => tx.send(()).is_ok(),
        None => false,
    }
}

pub async fn run_claude_login(bin: &Path, limit: Duration, cancel: oneshot::Receiver<()>) -> CommandResult<()> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(CLAUDE_LOGIN_ARGS).env("PATH", augmented_path()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| CommandError::io(format!("Could not start claude auth login: {e}")))?;
    let tail = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    let readers: Vec<_> =
        [child.stdout.take().map(|o| Box::new(o) as Box<dyn tokio::io::AsyncRead + Unpin + Send>), child.stderr.take().map(|e| Box::new(e) as _)]
            .into_iter()
            .flatten()
            .map(|mut pipe| {
                let tail = tail.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    while let Ok(n) = pipe.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        let mut t = tail.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                        t.extend_from_slice(&buf[..n]);
                        let excess = t.len().saturating_sub(LOGIN_OUTPUT_TAIL);
                        t.drain(..excess);
                    }
                })
            })
            .collect();
    let outcome = tokio::select! {
        r = tokio::time::timeout(limit, child.wait()) => match r {
            Ok(Ok(status)) if status.success() => Ok(()),
            Ok(Ok(status)) => Err(status.code()),
            Ok(Err(e)) => return Err(CommandError::io(format!("claude auth login failed: {e}"))),
            Err(_) => {
                let _ = child.kill().await;
                return Err(CommandError::timeout(format!("claude auth login did not finish within {} minutes", limit.as_secs() / 60)));
            }
        },
        Ok(()) = cancel => {
            let _ = child.kill().await;
            return Err(CommandError::io("Claude login cancelled"));
        }
    };
    for r in readers {
        let _ = tokio::time::timeout(Duration::from_millis(500), r).await;
    }
    outcome.map_err(|code| {
        let raw = tail.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
        let detail = login_error_detail(&String::from_utf8_lossy(&raw));
        let code = code.map_or_else(|| "killed by a signal".to_string(), |c| format!("exit code {c}"));
        CommandError::io(match detail {
            Some(d) => format!("claude auth login failed ({code}): {d}"),
            None => format!("claude auth login failed ({code})"),
        })
    })
}

fn login_error_detail(output: &str) -> Option<String> {
    let line = output.lines().map(str::trim).rfind(|l| !l.is_empty())?;
    if line.contains("://") {
        return None;
    }
    let clean: String = line.chars().filter(|c| !c.is_control()).take(200).collect();
    (!clean.is_empty()).then_some(clean)
}
