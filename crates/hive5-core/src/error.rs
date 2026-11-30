//! JSON-RPC errors with Hive5 Core's application codes (docs/HIVE5-CORE.md §3).

use serde::{Deserialize, Serialize};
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

/// Stable machine reason of an error, sent as `error.data.reason` (docs/HIVE5-CORE.md §3).
///
/// The snake_case strings are the wire contract: never rename one. A reason this build does not
/// know (sent by a newer daemon) deserializes to [`ErrorReason::Unknown`]. Mirrored in
/// `packages/hive5-core-client/src/error-reasons.ts` and in the OpenRPC schema (`ErrorReason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum ErrorReason {
    ParseError,
    InvalidRequest,
    LineTooLong,
    BatchUnsupported,
    MethodNotFound,
    InvalidParams,
    InvalidEnv,
    InvalidCwd,
    InvalidKind,
    InvalidConfigDir,
    ConfigDirForbidden,
    Internal,
    SessionNotFound,
    ApprovalNotFound,
    SubscriptionNotFound,
    AttachmentNotFound,
    SessionExited,
    AlreadyDecided,
    NotController,
    NotTerminal,
    HelloRequired,
    ProtocolMismatch,
    MaxSessions,
    QueueFull,
    ClaudeNotFound,
    IsolationUnavailable,
    IsolationRequired,
    UidRangeExhausted,
    SpawnError,
    ReplayGap,
    UnsupportedPlatform,
    Timeout,
    CwdForbidden,
    ShuttingDown,
    HerdrUnavailable,
    RunnerNotConfigured,
    // PLQ-427: `codex` not found / `agent.provider` other than claude, codex
    CodexNotFound,
    InvalidProvider,
    ClaudeUnavailable,
    // PLQ-470: input to a herdr pane arrives faster than the per-attachment limit
    RateLimited,
    #[serde(other)]
    Unknown,
}

impl ErrorReason {
    /// Every reason, in declaration order (the OpenRPC `ErrorReason` enum).
    pub const ALL: &'static [ErrorReason] = &[
        Self::ParseError,
        Self::InvalidRequest,
        Self::LineTooLong,
        Self::BatchUnsupported,
        Self::MethodNotFound,
        Self::InvalidParams,
        Self::InvalidEnv,
        Self::InvalidCwd,
        Self::InvalidKind,
        Self::InvalidConfigDir,
        Self::ConfigDirForbidden,
        Self::Internal,
        Self::SessionNotFound,
        Self::ApprovalNotFound,
        Self::SubscriptionNotFound,
        Self::AttachmentNotFound,
        Self::SessionExited,
        Self::AlreadyDecided,
        Self::NotController,
        Self::NotTerminal,
        Self::HelloRequired,
        Self::ProtocolMismatch,
        Self::MaxSessions,
        Self::QueueFull,
        Self::ClaudeNotFound,
        Self::IsolationUnavailable,
        Self::IsolationRequired,
        Self::UidRangeExhausted,
        Self::SpawnError,
        Self::ReplayGap,
        Self::UnsupportedPlatform,
        Self::Timeout,
        Self::CwdForbidden,
        Self::ShuttingDown,
        Self::HerdrUnavailable,
        Self::RunnerNotConfigured,
        Self::CodexNotFound,
        Self::InvalidProvider,
        Self::ClaudeUnavailable,
        Self::RateLimited,
        Self::Unknown,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::ParseError => "parse_error",
            Self::InvalidRequest => "invalid_request",
            Self::LineTooLong => "line_too_long",
            Self::BatchUnsupported => "batch_unsupported",
            Self::MethodNotFound => "method_not_found",
            Self::InvalidParams => "invalid_params",
            Self::InvalidEnv => "invalid_env",
            Self::InvalidCwd => "invalid_cwd",
            Self::InvalidKind => "invalid_kind",
            Self::InvalidConfigDir => "invalid_config_dir",
            Self::ConfigDirForbidden => "config_dir_forbidden",
            Self::Internal => "internal",
            Self::SessionNotFound => "session_not_found",
            Self::ApprovalNotFound => "approval_not_found",
            Self::SubscriptionNotFound => "subscription_not_found",
            Self::AttachmentNotFound => "attachment_not_found",
            Self::SessionExited => "session_exited",
            Self::AlreadyDecided => "already_decided",
            Self::NotController => "not_controller",
            Self::NotTerminal => "not_terminal",
            Self::HelloRequired => "hello_required",
            Self::ProtocolMismatch => "protocol_mismatch",
            Self::MaxSessions => "max_sessions",
            Self::QueueFull => "queue_full",
            Self::ClaudeNotFound => "claude_not_found",
            Self::IsolationUnavailable => "isolation_unavailable",
            Self::IsolationRequired => "isolation_required",
            Self::UidRangeExhausted => "uid_range_exhausted",
            Self::SpawnError => "spawn_error",
            Self::ReplayGap => "replay_gap",
            Self::UnsupportedPlatform => "unsupported_platform",
            Self::Timeout => "timeout",
            Self::CwdForbidden => "cwd_forbidden",
            Self::ShuttingDown => "shutting_down",
            Self::HerdrUnavailable => "herdr_unavailable",
            Self::RunnerNotConfigured => "runner_not_configured",
            Self::CodexNotFound => "codex_not_found",
            Self::InvalidProvider => "invalid_provider",
            Self::ClaudeUnavailable => "claude_unavailable",
            Self::RateLimited => "rate_limited",
            Self::Unknown => "unknown",
        }
    }

    /// Parse a wire string; anything unknown is [`ErrorReason::Unknown`].
    pub fn from_wire(s: &str) -> Self {
        Self::ALL.iter().copied().find(|r| r.as_str() == s).unwrap_or(Self::Unknown)
    }
}

impl std::fmt::Display for ErrorReason {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// An error answered to a JSON-RPC request: `{code, message, data: {reason, ...extra}}`.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub reason: ErrorReason,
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
    pub fn new(code: i64, reason: ErrorReason, message: impl Into<String>) -> Self {
        Self { code, reason, message: message.into(), extra: Map::new() }
    }

    pub fn with(mut self, key: &str, value: Value) -> Self {
        self.extra.insert(key.to_string(), value);
        self
    }

    pub fn to_json(&self) -> Value {
        let mut data = Map::new();
        data.insert("reason".into(), Value::String(self.reason.as_str().into()));
        for (k, v) in &self.extra {
            data.insert(k.clone(), v.clone());
        }
        json!({ "code": self.code, "message": self.message, "data": data })
    }

    pub fn parse_error() -> Self {
        Self::new(code::PARSE_ERROR, ErrorReason::ParseError, "Parse error")
    }
    pub fn invalid_request(reason: ErrorReason, message: impl Into<String>) -> Self {
        Self::new(code::INVALID_REQUEST, reason, message)
    }
    pub fn method_not_found(method: &str) -> Self {
        Self::new(code::METHOD_NOT_FOUND, ErrorReason::MethodNotFound, format!("Method not found: {method}"))
    }
    pub fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(code::INVALID_PARAMS, ErrorReason::InvalidParams, message)
    }
    pub fn invalid_params_reason(reason: ErrorReason, message: impl Into<String>) -> Self {
        Self::new(code::INVALID_PARAMS, reason, message)
    }
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(code::INTERNAL, ErrorReason::Internal, message)
    }
    pub fn not_found(reason: ErrorReason, message: impl Into<String>) -> Self {
        Self::new(code::NOT_FOUND, reason, message)
    }
    pub fn session_not_found(id: &str) -> Self {
        Self::not_found(ErrorReason::SessionNotFound, format!("No session {id}"))
    }
    pub fn invalid_state(reason: ErrorReason, message: impl Into<String>) -> Self {
        Self::new(code::INVALID_STATE, reason, message)
    }
    pub fn unauthorized(reason: ErrorReason, message: impl Into<String>) -> Self {
        Self::new(code::UNAUTHORIZED, reason, message)
    }
    pub fn limit(reason: ErrorReason, message: impl Into<String>) -> Self {
        Self::new(code::LIMIT, reason, message)
    }
    pub fn spawn_failed(reason: ErrorReason, message: impl Into<String>) -> Self {
        Self::new(code::SPAWN_FAILED, reason, message)
    }
    pub fn replay_gap(oldest_seq: u64) -> Self {
        Self::new(code::REPLAY_GAP, ErrorReason::ReplayGap, "Events after this number are no longer available").with("oldestSeq", json!(oldest_seq))
    }
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(code::UNSUPPORTED, ErrorReason::UnsupportedPlatform, message)
    }
    pub fn timeout(message: impl Into<String>) -> Self {
        Self::new(code::TIMEOUT, ErrorReason::Timeout, message)
    }
    pub fn cwd_forbidden(message: impl Into<String>) -> Self {
        Self::new(code::FORBIDDEN_PATH, ErrorReason::CwdForbidden, message)
    }

    /// Parse an `error` object of a JSON-RPC response (client side).
    pub fn from_json(v: &Value) -> Self {
        let code = v.get("code").and_then(Value::as_i64).unwrap_or(code::INTERNAL);
        let message = v.get("message").and_then(Value::as_str).unwrap_or("error").to_string();
        let mut extra = v.get("data").and_then(Value::as_object).cloned().unwrap_or_default();
        let reason = extra.remove("reason").and_then(|r| r.as_str().map(ErrorReason::from_wire)).unwrap_or(ErrorReason::Internal);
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

    #[test]
    fn reasons_keep_their_wire_strings() {
        for r in ErrorReason::ALL {
            assert_eq!(serde_json::to_value(r).unwrap(), Value::String(r.as_str().into()));
            assert_eq!(ErrorReason::from_wire(r.as_str()), *r);
            assert_eq!(serde_json::from_value::<ErrorReason>(Value::String(r.as_str().into())).unwrap(), *r);
        }
        assert_eq!(ErrorReason::NotController.as_str(), "not_controller");
        assert_eq!(ErrorReason::CwdForbidden.as_str(), "cwd_forbidden");
    }

    #[test]
    fn unknown_reasons_from_a_newer_daemon_parse() {
        let e = RpcError::from_json(&json!({"code": -32002, "message": "x", "data": {"reason": "brand_new"}}));
        assert_eq!(e.reason, ErrorReason::Unknown);
        assert_eq!(serde_json::from_value::<ErrorReason>(json!("brand_new")).unwrap(), ErrorReason::Unknown);
        assert_eq!(RpcError::from_json(&json!({"code": -32603, "message": "x"})).reason, ErrorReason::Internal);
    }
}
