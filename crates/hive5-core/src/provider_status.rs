//! Provider logins of this device (§10.9, PLQ-576, D60): the server keeps no provider login, so
//! the device tells it whether its owner is signed in here (`device.providers`). The report only
//! says whether runs can work on this device; it never grants anything on the server.
//!
//! Claude: `claude auth status --json` in the daemon user's clean environment (the same login a
//! session or a judge job uses, §9.2). Nothing secret is read or sent: the login state, the account
//! email and the plan name.

use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::process::Command;

use crate::daemon::Daemon;
use crate::isolation;
use crate::util::truncate_chars;

/// how long `claude auth status` may take
const STATUS_TIMEOUT: Duration = Duration::from_secs(20);
/// how often a connected device repeats its report (a login may change while it stays online)
pub const REPORT_EVERY: Duration = Duration::from_secs(15 * 60);

/// One provider's entry of `device.providers` from the output of `claude auth status --json`.
pub fn parse_claude_status(raw: &str) -> Value {
    let Ok(v) = serde_json::from_str::<Value>(raw.trim()) else {
        return json!({"id": "claude", "loggedIn": null, "error": "Unexpected answer of claude auth status"});
    };
    let s = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(|s| truncate_chars(s, 80));
    let mut out = json!({"id": "claude", "loggedIn": v.get("loggedIn").and_then(Value::as_bool).unwrap_or(false)});
    if let Some(email) = v.get("email").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 320) {
        out["email"] = json!(email);
    }
    if let Some(plan) = s("subscriptionType").or_else(|| s("planTier")) {
        out["plan"] = json!(plan);
    }
    out
}

/// The `claude` entry of this device's report; `None` where it means nothing (a root daemon
/// serves other uids and has no login of its own, §9.3).
pub async fn claude(d: &Arc<Daemon>) -> Option<Value> {
    #[cfg(unix)]
    if nix::unistd::geteuid().is_root() {
        return None;
    }
    let unknown = |error: &str| json!({"id": "claude", "loggedIn": null, "error": error});
    let program = d.cfg.claude_program();
    let Some(resolved) = isolation::resolve_program(&program, d.daemon_env.get("PATH").map(String::as_str)) else {
        return Some(unknown("Claude Code CLI (claude) not found on this device"));
    };
    let env = match isolation::build_env(&d.cfg, &d.daemon_env, None, &[("DISABLE_AUTOUPDATER", "1".into())]) {
        Ok(env) => env,
        Err(e) => return Some(unknown(&truncate_chars(&e.message, 200))),
    };
    let child = Command::new(resolved)
        .args(["auth", "status", "--json"])
        .env_clear()
        .envs(&env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .output();
    Some(match tokio::time::timeout(STATUS_TIMEOUT, child).await {
        Ok(Ok(out)) => parse_claude_status(&String::from_utf8_lossy(&out.stdout)),
        Ok(Err(e)) => unknown(&truncate_chars(&format!("Cannot run claude auth status: {e}"), 200)),
        Err(_) => unknown("claude auth status did not answer within 20 s"),
    })
}

/// The whole `device.providers` message (no message when there is nothing to say).
pub async fn report(d: &Arc<Daemon>) -> Option<Value> {
    let claude = claude(d).await?;
    Some(json!({"t": "device.providers", "providers": [claude]}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_in_with_account() {
        let v = parse_claude_status(r#"{"loggedIn":true,"authMethod":"claude.ai","email":"a@example.com","subscriptionType":"max","orgName":"X"}"#);
        assert_eq!(v, json!({"id": "claude", "loggedIn": true, "email": "a@example.com", "plan": "max"}));
    }

    #[test]
    fn signed_out() {
        let v = parse_claude_status(r#"{"loggedIn":false}"#);
        assert_eq!(v, json!({"id": "claude", "loggedIn": false}));
    }

    #[test]
    fn unreadable_answer_is_unknown() {
        let v = parse_claude_status("Not logged in. Run claude to sign in.");
        assert_eq!(v["loggedIn"], Value::Null);
        assert!(v["error"].as_str().is_some());
    }

    #[test]
    fn oversized_fields_are_bounded() {
        let long = "x".repeat(400);
        let v = parse_claude_status(&format!(r#"{{"loggedIn":true,"email":"{long}","subscriptionType":"{long}"}}"#));
        assert!(v.get("email").is_none());
        assert!(v["plan"].as_str().unwrap().chars().count() <= 80);
    }
}
