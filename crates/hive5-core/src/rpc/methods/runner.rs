use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use super::parse;
use crate::daemon::Daemon;
use crate::error::{RpcError, RpcResult};

pub(super) const METHODS: &[&str] = &["runner.status", "runner.configure", "runner.disable", "providers.report", "providers.limits"];

pub(super) fn handle(d: &Arc<Daemon>, method: &str, params: Value) -> RpcResult<Value> {
    match method {
        "runner.status" => Ok(json!({"runner": d.runner_info()})),
        "runner.configure" => {
            let p: crate::runner::ConfigureParams = parse(params)?;
            Ok(json!({"runner": crate::runner::configure(d, p)?}))
        }
        "runner.disable" => disable(d, params),
        "providers.report" => Ok(json!({"requested": d.report_providers()})),
        "providers.limits" => Ok(json!({"requested": d.report_limits()})),
        other => Err(RpcError::method_not_found(other)),
    }
}

fn disable(d: &Arc<Daemon>, params: Value) -> RpcResult<Value> {
    #[derive(Deserialize, Default)]
    struct P {
        forget: Option<bool>,
    }
    let p: P = parse(params)?;
    Ok(json!({"runner": crate::runner::disable(d, p.forget.unwrap_or(false))?}))
}
