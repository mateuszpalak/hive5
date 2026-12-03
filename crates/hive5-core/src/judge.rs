//! Judge jobs (docs/HIVE5-CORE.md §10.7, PLQ-571, D60 option f2): one short, tool-less model turn
//! on the device user's own provider login. The Hive5 server asks for it (`judge.start` on
//! `/ws/runner`) instead of calling a model itself: the channel router's scoring (D18), the
//! workflow draft (PLQ-528) and the multi-review judge (D52). Locally the same job is the
//! `judge.run` method.
//!
//! What a judge job is not: a session. It has no workspace (an empty scratch folder that is
//! removed afterwards), no tools (`--tools ""`, an empty `--strict-mcp-config`), no Hive5 MCP, no
//! journal entry and no transcript kept on the device. Prompt and answer are bounded, the turn has
//! a hard timeout, and only a few judges run at once.

use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation;
use crate::util::{tail_utf8, truncate_chars, uuid};

/// longest system prompt (characters)
pub const MAX_SYSTEM_CHARS: usize = 32_000;
/// longest prompt (characters); a workflow draft carries the org's catalog
pub const MAX_PROMPT_CHARS: usize = 200_000;
/// longest answer passed back (characters); the rest is cut
pub const MAX_OUTPUT_CHARS: usize = 100_000;
/// timeout when the caller names none
pub const DEFAULT_TIMEOUT_MS: u64 = 45_000;
pub const MIN_TIMEOUT_MS: u64 = 1_000;
/// a workflow draft on the provider's default model may take minutes
pub const MAX_TIMEOUT_MS: u64 = 300_000;
/// judges running at once on this device; more are refused (`max_sessions`)
pub const MAX_CONCURRENT: usize = 4;
/// stdout the daemon reads at most from one judge (the CLI's stream-json is far larger than the answer)
const MAX_STDOUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_MODEL_CHARS: usize = 100;

static RUNNING: AtomicUsize = AtomicUsize::new(0);

/// `judge.run` params; the `/ws/runner` `judge.start` message carries the same fields.
#[derive(Debug, Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct JudgeParams {
    /// `claude` (the default); other providers are refused (`invalid_provider`)
    #[serde(default)]
    pub provider: Option<String>,
    /// model id for `--model`; absent = the CLI's default model
    #[serde(default)]
    pub model: Option<String>,
    /// replaces the CLI's system prompt
    pub system: String,
    pub prompt: String,
    /// abandon the turn after this many ms (default 45 s, 1 s to 5 min)
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

/// `judge.run` result
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct JudgeResult {
    /// the answer (at most 100 000 characters)
    pub text: String,
    /// the model the CLI reported, else the requested one
    pub model: Option<String>,
    /// the answer was longer than the limit and was cut
    pub truncated: bool,
    pub duration_ms: u64,
}

struct Slot;

impl Slot {
    fn take() -> Option<Self> {
        let mut n = RUNNING.load(Ordering::SeqCst);
        loop {
            if n >= MAX_CONCURRENT {
                return None;
            }
            match RUNNING.compare_exchange(n, n + 1, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => return Some(Slot),
                Err(now) => n = now,
            }
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        RUNNING.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Check the params before anything starts (shared by `judge.run` and the runner).
pub fn validate(p: &JudgeParams) -> RpcResult<Duration> {
    match p.provider.as_deref() {
        None | Some("") | Some("claude") => {}
        Some(other) => {
            return Err(RpcError::invalid_params_reason(ErrorReason::InvalidProvider, format!("A judge job runs only on Claude, not on {other}")));
        }
    }
    if p.system.chars().count() > MAX_SYSTEM_CHARS {
        return Err(RpcError::invalid_params(format!("The system prompt is longer than {MAX_SYSTEM_CHARS} characters")));
    }
    if p.prompt.trim().is_empty() {
        return Err(RpcError::invalid_params("The prompt is empty"));
    }
    if p.prompt.chars().count() > MAX_PROMPT_CHARS {
        return Err(RpcError::invalid_params(format!("The prompt is longer than {MAX_PROMPT_CHARS} characters")));
    }
    if let Some(m) = p.model.as_deref().filter(|m| !m.is_empty()) {
        let ok = m.len() <= MAX_MODEL_CHARS
            && !m.starts_with('-')
            && m.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '[' | ']' | '/' | '@'));
        if !ok {
            return Err(RpcError::invalid_params("Invalid model name"));
        }
    }
    let ms = p.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
    Ok(Duration::from_millis(ms))
}

/// What the CLI said during the turn.
#[derive(Default)]
struct Answer {
    model: Option<String>,
    text: String,
    result: Option<String>,
    failed: Option<String>,
    finished: bool,
}

impl Answer {
    fn line(&mut self, line: &str) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return };
        match v.get("type").and_then(Value::as_str) {
            Some("system") if v.get("subtype").and_then(Value::as_str) == Some("init") => {
                if let Some(m) = v.get("model").and_then(Value::as_str) {
                    self.model = Some(m.to_string());
                }
            }
            Some("assistant") => {
                if let Some(blocks) = v.pointer("/message/content").and_then(Value::as_array) {
                    for b in blocks {
                        if b.get("type").and_then(Value::as_str) == Some("text") {
                            if let Some(t) = b.get("text").and_then(Value::as_str) {
                                if self.text.len() < MAX_OUTPUT_CHARS * 4 {
                                    self.text.push_str(t);
                                }
                            }
                        }
                    }
                }
            }
            Some("result") => {
                self.finished = true;
                let is_error = v.get("is_error").and_then(Value::as_bool).unwrap_or(false) || v.get("subtype").and_then(Value::as_str) != Some("success");
                let text = v.get("result").and_then(Value::as_str).map(str::to_string);
                if is_error {
                    let errors = v
                        .get("errors")
                        .and_then(Value::as_array)
                        .map(|e| e.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("; "))
                        .unwrap_or_default();
                    let subtype = v.get("subtype").and_then(Value::as_str).unwrap_or("error");
                    self.failed = Some(
                        text.filter(|t| !t.is_empty())
                            .or_else(|| (!errors.is_empty()).then_some(errors))
                            .unwrap_or_else(|| format!("The model call failed ({subtype})")),
                    );
                } else {
                    self.result = text;
                }
            }
            _ => {}
        }
    }
}

/// Run one judge turn (validates first).
pub async fn run(d: &Arc<Daemon>, p: JudgeParams) -> RpcResult<JudgeResult> {
    let timeout = validate(&p)?;
    #[cfg(unix)]
    if nix::unistd::geteuid().is_root() {
        // a root daemon serves other uids (§9.3); a judge has no session uid and never runs as root
        return Err(RpcError::spawn_failed(ErrorReason::IsolationRequired, "A judge job does not run as root: run Hive5 Core as the device user"));
    }
    let _slot = Slot::take().ok_or_else(|| RpcError::limit(ErrorReason::MaxSessions, "Too many judge jobs at once on this device"))?;
    let program = d.cfg.claude_program();
    let resolved = isolation::resolve_program(&program, d.daemon_env.get("PATH").map(String::as_str))
        .ok_or_else(|| RpcError::spawn_failed(ErrorReason::ClaudeNotFound, "Claude Code CLI (claude) not found: install it"))?;
    let dir = d.paths.state.join("judge").join(uuid());
    crate::store::ensure_private_dir(&dir).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot prepare the judge folder: {e}")))?;
    let out = turn(d, &resolved, &dir, &p, timeout).await;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    out
}

async fn turn(d: &Arc<Daemon>, program: &Path, dir: &Path, p: &JudgeParams, timeout: Duration) -> RpcResult<JudgeResult> {
    let started = Instant::now();
    let write = |name: &str, bytes: &[u8]| -> RpcResult<std::path::PathBuf> {
        let f = dir.join(name);
        crate::store::write_atomic(&f, bytes, 0o600).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.to_string()))?;
        Ok(f)
    };
    // no tools: nothing built in, no MCP server (not even the permission tool), no Hive5 tools
    let mcp = write("mcp.json", b"{\"mcpServers\":{}}\n")?;
    let system = write("system.txt", p.system.as_bytes())?;
    let mut args: Vec<String> = vec![
        "-p".into(),
        "--verbose".into(),
        "--output-format".into(),
        "stream-json".into(),
        "--input-format".into(),
        "stream-json".into(),
        "--max-turns".into(),
        "1".into(),
        "--tools".into(),
        String::new(),
        "--strict-mcp-config".into(),
        "--mcp-config".into(),
        mcp.to_string_lossy().into_owned(),
        "--setting-sources".into(),
        "user".into(),
        "--system-prompt-file".into(),
        system.to_string_lossy().into_owned(),
    ];
    if let Some(m) = p.model.as_ref().filter(|m| !m.is_empty()) {
        args.extend(["--model".into(), m.clone()]);
    }
    // §9.2: a clean environment; the CLI uses the daemon user's own login (~/.claude)
    let env = isolation::build_env(&d.cfg, &d.daemon_env, None, &[("CLAUDE_CODE_ENTRYPOINT", "hive5-core".into()), ("DISABLE_AUTOUPDATER", "1".into())])?;
    let mut child = Command::new(program)
        .args(&args)
        .env_clear()
        .envs(&env)
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot start Claude Code: {e}")))?;
    let mut stdin = child.stdin.take().ok_or_else(|| RpcError::internal("no stdin"))?;
    let stdout = child.stdout.take().ok_or_else(|| RpcError::internal("no stdout"))?;
    let mut stderr = child.stderr.take().ok_or_else(|| RpcError::internal("no stderr"))?;
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        let _ = (&mut stderr).take(1024 * 1024).read_to_end(&mut buf).await;
        tail_utf8(&buf, 2000)
    });
    let message = json!({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": p.prompt}]}});
    let mut line = message.to_string().into_bytes();
    line.push(b'\n');

    let work = async {
        stdin.write_all(&line).await.map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot send the prompt: {e}")))?;
        stdin.flush().await.map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot send the prompt: {e}")))?;
        let mut answer = Answer::default();
        let mut reader = BufReader::new(stdout);
        let mut read = 0usize;
        let mut buf = String::new();
        loop {
            buf.clear();
            let n = reader.read_line(&mut buf).await.map_err(|e| RpcError::internal(format!("Reading the answer failed: {e}")))?;
            if n == 0 {
                break;
            }
            read += n;
            if read > MAX_STDOUT_BYTES {
                return Err(RpcError::internal("The answer is too long"));
            }
            answer.line(buf.trim_end());
            if answer.finished {
                break;
            }
        }
        // stdin stays open until the turn's result (the CLI may stop on end of input); the
        // process is killed right after
        drop(stdin);
        Ok::<Answer, RpcError>(answer)
    };
    let answer = match tokio::time::timeout(timeout, work).await {
        Ok(r) => r,
        Err(_) => Err(RpcError::timeout(format!("The judge did not answer within {} s", timeout.as_secs().max(1)))),
    };
    // the turn is over (or abandoned): the CLI never outlives the job
    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(5), child.wait()).await;
    let stderr_tail = tokio::time::timeout(Duration::from_secs(2), stderr_task).await.ok().and_then(Result::ok).unwrap_or_default();
    let answer = answer?;
    if let Some(err) = answer.failed {
        return Err(RpcError::spawn_failed(ErrorReason::SpawnError, truncate_chars(&err, 2000)));
    }
    if !answer.finished {
        let why = if stderr_tail.trim().is_empty() {
            "Claude Code ended without an answer".to_string()
        } else {
            format!("Claude Code ended without an answer: {}", stderr_tail.trim())
        };
        return Err(RpcError::spawn_failed(ErrorReason::SpawnError, truncate_chars(&why, 2000)));
    }
    let full = answer.result.filter(|r| !r.is_empty()).unwrap_or(answer.text);
    let truncated = full.chars().count() > MAX_OUTPUT_CHARS;
    let text = if truncated { truncate_chars(&full, MAX_OUTPUT_CHARS) } else { full };
    Ok(JudgeResult {
        text,
        model: answer.model.or_else(|| p.model.clone().filter(|m| !m.is_empty())),
        truncated,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(prompt: &str) -> JudgeParams {
        JudgeParams { provider: None, model: None, system: "s".into(), prompt: prompt.into(), timeout_ms: None }
    }

    #[test]
    fn validates_bounds_provider_and_model() {
        assert_eq!(validate(&params("x")).unwrap(), Duration::from_millis(DEFAULT_TIMEOUT_MS));
        assert_eq!(validate(&JudgeParams { timeout_ms: Some(10), ..params("x") }).unwrap(), Duration::from_millis(MIN_TIMEOUT_MS));
        assert_eq!(validate(&JudgeParams { timeout_ms: Some(10_000_000), ..params("x") }).unwrap(), Duration::from_millis(MAX_TIMEOUT_MS));
        assert_eq!(validate(&params("  ")).unwrap_err().reason, ErrorReason::InvalidParams);
        assert!(validate(&params(&"x".repeat(MAX_PROMPT_CHARS + 1))).is_err());
        assert!(validate(&JudgeParams { system: "x".repeat(MAX_SYSTEM_CHARS + 1), ..params("x") }).is_err());
        assert_eq!(validate(&JudgeParams { provider: Some("codex".into()), ..params("x") }).unwrap_err().reason, ErrorReason::InvalidProvider);
        assert!(validate(&JudgeParams { provider: Some("claude".into()), model: Some("claude-haiku-4-5".into()), ..params("x") }).is_ok());
        assert!(validate(&JudgeParams { model: Some("--dangerously-skip-permissions".into()), ..params("x") }).is_err());
        assert!(validate(&JudgeParams { model: Some("haiku; rm -rf /".into()), ..params("x") }).is_err());
    }

    #[test]
    fn reads_the_answer_from_stream_json() {
        let mut a = Answer::default();
        a.line(r#"{"type":"system","subtype":"init","model":"claude-haiku"}"#);
        a.line(r#"{"type":"assistant","message":{"content":[{"type":"text","text":"{\"a1\":"}]}}"#);
        a.line("not json");
        assert!(!a.finished);
        a.line(r#"{"type":"result","subtype":"success","is_error":false,"result":"{\"a1\":9}"}"#);
        assert!(a.finished);
        assert_eq!(a.result.as_deref(), Some("{\"a1\":9}"));
        assert_eq!(a.model.as_deref(), Some("claude-haiku"));
        assert!(a.failed.is_none());

        let mut f = Answer::default();
        f.line(r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["Invalid API key"]}"#);
        assert_eq!(f.failed.as_deref(), Some("Invalid API key"));
        let mut g = Answer::default();
        g.line(r#"{"type":"result","subtype":"success","is_error":true,"result":"Claude AI usage limit reached|1767225600"}"#);
        assert_eq!(g.failed.as_deref(), Some("Claude AI usage limit reached|1767225600"));
    }

    #[test]
    fn only_a_few_judges_run_at_once() {
        let slots: Vec<Slot> = (0..MAX_CONCURRENT).map(|_| Slot::take().unwrap()).collect();
        assert!(Slot::take().is_none());
        drop(slots);
        assert!(Slot::take().is_some());
    }
}
