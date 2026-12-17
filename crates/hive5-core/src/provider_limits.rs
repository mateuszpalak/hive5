use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::agent::mapper::LIMIT_WINDOWS;
use crate::daemon::Daemon;
use crate::isolation;
use crate::types::{ProviderLimitWindow, ProviderLimits};
use crate::util::{now_iso, truncate_chars};

const READ_TIMEOUT: Duration = Duration::from_secs(30);
pub const REPORT_EVERY: Duration = Duration::from_secs(5 * 60);
const USAGE_REQUEST_ID: &str = "hive5-usage";
const MAX_LINES: usize = 500;

pub fn usage_request() -> String {
    let init = json!({"type": "control_request", "request_id": "hive5-init", "request": {"subtype": "initialize"}});
    let usage = json!({"type": "control_request", "request_id": USAGE_REQUEST_ID, "request": {"subtype": "get_usage", "skip_behaviors": true}});
    format!("{init}\n{usage}\n")
}

pub enum UsageLine {
    Other,
    Limits(ProviderLimits),
    Failed(String),
}

pub fn parse_usage_line(line: &str) -> UsageLine {
    let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { return UsageLine::Other };
    if v.get("type").and_then(Value::as_str) != Some("control_response") {
        return UsageLine::Other;
    }
    let Some(resp) = v.get("response") else { return UsageLine::Other };
    if resp.get("request_id").and_then(Value::as_str) != Some(USAGE_REQUEST_ID) {
        return UsageLine::Other;
    }
    if resp.get("subtype").and_then(Value::as_str) != Some("success") {
        let msg = resp.get("error").and_then(Value::as_str).unwrap_or("Claude did not return the plan limits");
        return UsageLine::Failed(truncate_chars(msg, 200));
    }
    let body = resp.get("response").cloned().unwrap_or(Value::Null);
    UsageLine::Limits(normalize_usage(&body))
}

pub fn normalize_usage(body: &Value) -> ProviderLimits {
    let mut windows = Vec::new();
    let available = body.get("rate_limits_available").and_then(Value::as_bool) == Some(true);
    let limits = body.get("rate_limits").and_then(Value::as_object).filter(|_| available);
    for (id, label) in LIMIT_WINDOWS {
        let Some(w) = limits.and_then(|l| l.get(*id)).and_then(Value::as_object) else { continue };
        let used = w.get("utilization").and_then(Value::as_f64).filter(|u| u.is_finite()).map(|u| (u.clamp(0.0, 100.0) * 10.0).round() / 10.0);
        let resets_at = w.get("resets_at").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 40).map(str::to_string);
        windows.push(ProviderLimitWindow { id: (*id).into(), label: (*label).into(), used_percent: used, resets_at });
    }
    ProviderLimits { provider: "claude".into(), windows, fetched_at: now_iso(), stale: false }
}

pub async fn read_claude(d: &Arc<Daemon>) -> Result<ProviderLimits, String> {
    #[cfg(unix)]
    if nix::unistd::geteuid().is_root() {
        return Err("Limits are not read when hive5-core runs as root".into());
    }
    let program = d.cfg.claude_program();
    let resolved = match d.host_program(&program) {
        Ok(p) => p,
        Err(isolation::HostProgram::NotFound) => return Err("Claude Code CLI (claude) not found on this device".into()),
        Err(isolation::HostProgram::Refused(m)) => return Err(m),
    };
    let env = isolation::build_env(&d.cfg, &d.daemon_env, None, &[("DISABLE_AUTOUPDATER", "1".into())]).map_err(|e| truncate_chars(&e.message, 200))?;
    let mut child = Command::new(resolved)
        .args(["-p", "--verbose", "--output-format", "stream-json", "--input-format", "stream-json", "--setting-sources", ""])
        .env_clear()
        .envs(&env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| truncate_chars(&format!("Cannot run claude: {e}"), 200))?;
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err("Cannot talk to claude".into());
    };
    let exchange = async move {
        stdin.write_all(usage_request().as_bytes()).await.map_err(|e| format!("Cannot write to claude: {e}"))?;
        let mut lines = BufReader::new(stdout).lines();
        for _ in 0..MAX_LINES {
            match lines.next_line().await {
                Ok(Some(line)) => match parse_usage_line(&line) {
                    UsageLine::Other => {}
                    UsageLine::Limits(l) => return Ok(l),
                    UsageLine::Failed(m) => return Err(m),
                },
                Ok(None) => break,
                Err(e) => return Err(format!("Cannot read from claude: {e}")),
            }
        }
        Err("claude ended without the plan limits".to_string())
    };
    let out = tokio::time::timeout(READ_TIMEOUT, exchange).await.unwrap_or_else(|_| Err("claude did not return the plan limits within 30 s".into()));
    let _ = child.start_kill();
    out
}

pub fn message(limits: &ProviderLimits) -> Option<Value> {
    (!limits.windows.is_empty()).then(|| json!({"t": "device.limits", "provider": "claude", "limits": limits}))
}

pub async fn report(d: &Arc<Daemon>) -> Option<Value> {
    match read_claude(d).await {
        Ok(limits) => message(&limits),
        Err(e) => {
            tracing::debug!(error = %e, "reading the Claude limits failed");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(response: &Value) -> String {
        json!({"type": "control_response", "response": response}).to_string()
    }

    #[test]
    fn reads_the_plan_windows_in_percent() {
        let l = line(&json!({"subtype": "success", "request_id": USAGE_REQUEST_ID, "response": {
            "rate_limits_available": true,
            "rate_limits": {
                "five_hour": {"utilization": 42.04, "resets_at": "2026-12-17T15:00:00Z"},
                "seven_day": {"utilization": 130, "resets_at": null},
                "seven_day_oauth_apps": {"utilization": 3, "resets_at": null}
            }
        }}));
        let UsageLine::Limits(limits) = parse_usage_line(&l) else { panic!("no limits") };
        assert_eq!(limits.windows.len(), 2);
        assert_eq!(limits.windows[0].id, "five_hour");
        assert_eq!(limits.windows[0].used_percent, Some(42.0));
        assert_eq!(limits.windows[0].resets_at.as_deref(), Some("2026-12-17T15:00:00Z"));
        assert_eq!(limits.windows[1].used_percent, Some(100.0));
        assert_eq!(limits.windows[1].resets_at, None);
        let msg = message(&limits).unwrap();
        assert_eq!(msg["t"], "device.limits");
        assert_eq!(msg["limits"]["windows"][0]["usedPercent"], 42.0);
    }

    #[test]
    fn no_plan_limits_gives_no_windows_and_no_message() {
        let l = line(&json!({"subtype": "success", "request_id": USAGE_REQUEST_ID, "response": {"rate_limits_available": false, "rate_limits": null}}));
        let UsageLine::Limits(limits) = parse_usage_line(&l) else { panic!("no limits") };
        assert!(limits.windows.is_empty());
        assert!(message(&limits).is_none());
    }

    #[test]
    fn errors_and_other_lines() {
        let l = line(&json!({"subtype": "error", "request_id": USAGE_REQUEST_ID, "error": "nope"}));
        assert!(matches!(parse_usage_line(&l), UsageLine::Failed(m) if m == "nope"));
        let other = line(&json!({"subtype": "success", "request_id": "hive5-init", "response": {}}));
        assert!(matches!(parse_usage_line(&other), UsageLine::Other));
        assert!(matches!(parse_usage_line("{\"type\":\"system\"}"), UsageLine::Other));
        assert!(matches!(parse_usage_line("not json"), UsageLine::Other));
    }

    #[test]
    fn the_request_initializes_before_asking() {
        let req = usage_request();
        let lines: Vec<Value> = req.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines[0]["request"]["subtype"], "initialize");
        assert_eq!(lines[1]["request"]["subtype"], "get_usage");
        assert_eq!(lines[1]["request_id"], USAGE_REQUEST_ID);
    }
}
