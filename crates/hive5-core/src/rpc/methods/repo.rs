use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use super::parse;
use crate::daemon::Daemon;
use crate::error::{RpcError, RpcResult};
use crate::repo_clone::{RepoCloneCancelResult, RepoCloneParams};
use crate::rpc::conn::ConnHandle;

pub(super) const METHODS: &[&str] = &["repo.clone", "repo.clone.cancel"];

pub(super) fn handle(d: &Arc<Daemon>, conn: &Arc<ConnHandle>, method: &str, params: Value) -> RpcResult<Value> {
    match method {
        "repo.clone" => {
            let p: RepoCloneParams = parse(params)?;
            let started = crate::repo_clone::start(d, conn.clone(), p)?;
            serde_json::to_value(started).map_err(|e| RpcError::internal(e.to_string()))
        }
        "repo.clone.cancel" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct P {
                clone_id: String,
            }
            let p: P = parse(params)?;
            serde_json::to_value(RepoCloneCancelResult { cancelled: d.clones.cancel(&p.clone_id) }).map_err(|e| RpcError::internal(e.to_string()))
        }
        other => Err(RpcError::method_not_found(other)),
    }
}
