//! JSON-RPC errors with Hive5 Core's application codes (docs/HIVE-CORE.md §3).

use serde_json::{json, Map, Value};

pub mod code {
    pub const PARSE_ERROR: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL: i64 = -32603;
    pub const NOT_FOUND: i64 = -32001;
    pub const INVALID_STATE: i64 = -32002;
    pub const UNAUTHORIZED: i64 = -32003;
    pub const LIMIT: i64 = -32004;
    pub const SPAWN_FAILED: i64 = -32005;
    pub const REPLAY_GAP: i64 = -32006;
    pub const UNSUPPORTED: i64 = -32007;
    pub const TIMEOUT: i64 = -32008;
    pub const FORBIDDEN_PATH: i64 = -32009;
}

/// An error answered to a JSON-RPC request: `{code, message, data: {reason, ...extra}}`.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub reason: String,
    pub message: String,
    pub extra: Map<String, Value>,
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({}, {})", self.message, self.code, self.reason)
    }
}

impl std::error::Error for RpcError {}

pub type RpcResult<T> = Result<T, RpcError>;

impl RpcError {
    pub fn new(code: i64, reason: &str, message: impl Into<String>) -> Self {
        Self { code, reason: reason.to_string(), message: message.into(), extra: Map::new() }
    }

    pub fn with(mut self, key: &str, value: Value) -> Self {
        self.extra.insert(key.to_string(), value);
        self
    }

    pub fn to_json(&self) -> Value {
        let mut data = Map::new();
        data.insert("reason".into(), Value::String(self.reason.clone()));
        for (k, v) in &self.extra {
            data.insert(k.clone(), v.clone());
        }
        json!({ "code": self.code, "message": self.message, "data": data })
    }

    pub fn parse_error() -> Self {
        Self::new(code::PARSE_ERROR, "parse_error", "Parse error")
    }
    pub fn invalid_request(reason: &str, message: impl Into<String>) -> Self {
        Self::new(code::INVALID_REQUEST, reason, message)
    }
    pub fn method_not_found(method: &str) -> Self {
        Self::new(code::METHOD_NOT_FOUND, "method_not_found", format!("Method not found: {method}"))
    }
    pub fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(code::INVALID_PARAMS, "invalid_params", message)
    }
    pub fn invalid_params_reason(reason: &str, message: impl Into<String>) -> Self {
        Self::new(code::INVALID_PARAMS, reason, message)
    }
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(code::INTERNAL, "internal", message)
    }
    pub fn not_found(reason: &str, message: impl Into<String>) -> Self {
        Self::new(code::NOT_FOUND, reason, message)
    }
    pub fn session_not_found(id: &str) -> Self {
        Self::not_found("session_not_found", format!("Nie ma sesji {id}"))
    }
    pub fn invalid_state(reason: &str, message: impl Into<String>) -> Self {
        Self::new(code::INVALID_STATE, reason, message)
    }
    pub fn unauthorized(reason: &str, message: impl Into<String>) -> Self {
        Self::new(code::UNAUTHORIZED, reason, message)
    }
    pub fn limit(reason: &str, message: impl Into<String>) -> Self {
        Self::new(code::LIMIT, reason, message)
    }
    pub fn spawn_failed(reason: &str, message: impl Into<String>) -> Self {
        Self::new(code::SPAWN_FAILED, reason, message)
    }
    pub fn replay_gap(oldest_seq: u64) -> Self {
        Self::new(code::REPLAY_GAP, "replay_gap", "Zdarzenia po tym numerze nie są już dostępne").with("oldestSeq", json!(oldest_seq))
    }
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(code::UNSUPPORTED, "unsupported_platform", message)
    }
    pub fn timeout(message: impl Into<String>) -> Self {
        Self::new(code::TIMEOUT, "timeout", message)
    }
    pub fn cwd_forbidden(message: impl Into<String>) -> Self {
        Self::new(code::FORBIDDEN_PATH, "cwd_forbidden", message)
    }

    /// Parse an `error` object of a JSON-RPC response (client side).
    pub fn from_json(v: &Value) -> Self {
        let code = v.get("code").and_then(Value::as_i64).unwrap_or(code::INTERNAL);
        let message = v.get("message").and_then(Value::as_str).unwrap_or("error").to_string();
        let mut extra = v.get("data").and_then(Value::as_object).cloned().unwrap_or_default();
        let reason = extra.remove("reason").and_then(|r| r.as_str().map(str::to_string)).unwrap_or_else(|| "internal".into());
        Self { code, reason, message, extra }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_shape() {
        let e = RpcError::replay_gap(42);
        let j = e.to_json();
        assert_eq!(j["code"], -32006);
        assert_eq!(j["data"]["reason"], "replay_gap");
        assert_eq!(j["data"]["oldestSeq"], 42);
        let back = RpcError::from_json(&j);
        assert_eq!(back, e);
    }
}
