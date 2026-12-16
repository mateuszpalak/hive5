use std::sync::Arc;

use serde_json::Value;

use super::parse;
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};

pub(super) const METHODS: &[&str] = &["judge.run", "review.git"];

pub(super) async fn handle(d: &Arc<Daemon>, method: &str, params: Value) -> RpcResult<Value> {
    match method {
        "judge.run" => {
            let p: crate::judge::JudgeParams = parse(params)?;
            serde_json::to_value(crate::judge::run(d, p).await?).map_err(|e| RpcError::internal(e.to_string()))
        }
        "review.git" => review_git(d, params).await,
        other => Err(RpcError::method_not_found(other)),
    }
}

async fn review_git(d: &Daemon, params: Value) -> RpcResult<Value> {
    let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
    let dir = crate::isolation::confine(&d.workspace_roots(), &cwd)?;
    if !crate::review_git::is_repository(&dir) {
        return Err(RpcError::invalid_params_reason(ErrorReason::InvalidCwd, "The directory is not a git repository"));
    }
    let op: crate::review_git::ReviewOp = parse(params)?;
    let cfg = crate::runner::RunnerConfig::load(&d.paths);
    let result = crate::review_git::execute(&dir, op, cfg.known_remote(&dir)).await.map_err(RpcError::internal)?;
    serde_json::to_value(result).map_err(|e| RpcError::internal(e.to_string()))
}
