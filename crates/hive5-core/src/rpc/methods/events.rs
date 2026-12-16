use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use super::parse;
use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::rpc::conn::ConnHandle;
use crate::types::EventFilter;

pub(super) const METHODS: &[&str] = &["events.subscribe", "events.unsubscribe"];

pub(super) async fn handle(d: &Arc<Daemon>, conn: &Arc<ConnHandle>, method: &str, params: Value, id: &Value) -> RpcResult<Option<Value>> {
    match method {
        "events.subscribe" => {
            let f: EventFilter = parse(params)?;
            let (d, conn, id) = (d.clone(), conn.clone(), id.clone());
            tokio::task::spawn_blocking(move || d.bus.subscribe_conn(&conn, &id, f))
                .await
                .map_err(|e| RpcError::internal(format!("events.subscribe failed: {e}")))??;
            Ok(None)
        }
        "events.unsubscribe" => unsubscribe(d, conn, params).map(Some),
        other => Err(RpcError::method_not_found(other)),
    }
}

fn unsubscribe(d: &Daemon, conn: &ConnHandle, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        subscription_id: String,
    }
    let p: P = parse(params)?;
    if !d.bus.unsubscribe(&p.subscription_id, Some(&conn.id)) {
        return Err(RpcError::not_found(ErrorReason::SubscriptionNotFound, "No such subscription"));
    }
    Ok(json!({"ok": true}))
}
