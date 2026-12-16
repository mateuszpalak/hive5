use serde::Deserialize;
use serde_json::{json, Value};

use super::{input_bytes, parse};
use crate::daemon::Daemon;
use crate::error::{RpcError, RpcResult};
use crate::rpc::conn::ConnHandle;

pub(super) const METHODS: &[&str] = &["terminal.input", "terminal.resize"];

pub(super) async fn handle(d: &Daemon, conn: &ConnHandle, method: &str, params: Value) -> RpcResult<Value> {
    match method {
        "terminal.input" => input(d, conn, params).await,
        "terminal.resize" => resize(d, conn, params),
        other => Err(RpcError::method_not_found(other)),
    }
}

async fn input(d: &Daemon, conn: &ConnHandle, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        session_id: String,
        data: Option<String>,
        data_base64: Option<String>,
        keys: Option<Vec<String>>,
    }
    let p: P = parse(params)?;
    let bytes = input_bytes(p.data, p.data_base64, p.keys)?;
    d.terminal_input(Some(&conn.id), &p.session_id, &bytes).await?;
    Ok(json!({"ok": true}))
}

fn resize(d: &Daemon, conn: &ConnHandle, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct P {
        session_id: String,
        cols: u16,
        rows: u16,
    }
    let p: P = parse(params)?;
    d.terminal_resize(Some(&conn.id), &p.session_id, p.cols, p.rows)?;
    Ok(json!({"ok": true}))
}
