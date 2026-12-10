use serde::Deserialize;
use serde_json::{json, Value};

use super::parse;
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};

pub(super) const METHODS: &[&str] = &["claude.sessions", "claude.read"];

pub(super) async fn handle(d: &Daemon, method: &str, params: Value) -> RpcResult<Value> {
    match method {
        "claude.sessions" => history(d, true, params).await,
        "claude.read" => history(d, false, params).await,
        other => Err(RpcError::method_not_found(other)),
    }
}

async fn history(d: &Daemon, list: bool, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize, Default)]
    #[serde(rename_all = "camelCase")]
    struct P {
        limit: Option<u32>,
        session_id: Option<String>,
    }
    let p: P = parse(params)?;
    let root = crate::claude_history::projects_dir(&d.daemon_env)
        .ok_or_else(|| RpcError::invalid_state(ErrorReason::ClaudeUnavailable, "The Claude Code directory (~/.claude) was not found"))?;
    let out = tokio::task::spawn_blocking(move || {
        if list {
            let limit =
                p.limit.map_or(crate::claude_history::MAX_LISTED, |l| usize::try_from(l).unwrap_or(usize::MAX).clamp(1, crate::claude_history::MAX_LISTED));
            Ok(json!({"sessions": crate::claude_history::list(&root, limit)}))
        } else {
            crate::claude_history::read(&root, p.session_id.as_deref().unwrap_or("")).map(|t| json!({"transcript": t}))
        }
    })
    .await
    .map_err(|e| RpcError::internal(e.to_string()))?;
    out.map_err(|e| RpcError::invalid_state(ErrorReason::ClaudeUnavailable, e))
}
