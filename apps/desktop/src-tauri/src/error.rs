use serde::Serialize;
use specta::Type;

const RPC_INTERNAL: i32 = -32603;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type, thiserror::Error)]
#[serde(tag = "kind")]
pub enum CommandError {
    #[error("{message}")]
    CoreUnavailable { message: String },
    #[error("{message}")]
    Core { code: i32, reason: Option<String>, message: String },
    #[error("{message}")]
    Protocol { message: String },
    #[error("{message}")]
    InvalidArgument { message: String },
    #[error("{message}")]
    NotAllowed { message: String },
    #[error("{message}")]
    Timeout { message: String },
    #[error("{message}")]
    Io { message: String },
    #[error("{message}")]
    Network { message: String },
    #[error("{message}")]
    Update { message: String },
    #[cfg_attr(desktop, allow(dead_code))]
    #[error("{message}")]
    Unsupported { message: String },
    #[error("{message}")]
    Vps { code: VpsErrorCode, message: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VpsErrorCode {
    SshMissing,
    KeyscanMissing,
    InvalidHost,
    InvalidArgs,
    HostUnreachable,
    HostKeyUnknown,
    HostKeyMismatch,
    AuthFailed,
    SudoPasswordRequired,
    SudoMissing,
    CurlMissing,
    InstallerUnavailable,
    PairingTokenRejected,
    TailscaleJoinFailed,
    AlreadyRunning,
    Cancelled,
    Timeout,
    SshFailed,
    InstallFailed,
    NoHive5Server,
    AlreadySetUp,
    SetupTokenNotFound,
    SeveralServers,
    ServerNotReady,
    DockerMissing,
    TailscaleUnavailable,
    TailscaleHttpsDisabled,
    TailscaleServeBusy,
    TailscaleServeFailed,
}

impl CommandError {
    pub fn core_unavailable(message: impl Into<String>) -> Self {
        Self::CoreUnavailable { message: message.into() }
    }

    pub fn protocol(message: impl Into<String>) -> Self {
        Self::Protocol { message: message.into() }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::InvalidArgument { message: message.into() }
    }

    pub fn not_allowed(message: impl Into<String>) -> Self {
        Self::NotAllowed { message: message.into() }
    }

    pub fn timeout(message: impl Into<String>) -> Self {
        Self::Timeout { message: message.into() }
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self::Io { message: message.into() }
    }

    pub fn network(message: impl Into<String>) -> Self {
        Self::Network { message: message.into() }
    }

    pub fn update(message: impl Into<String>) -> Self {
        Self::Update { message: message.into() }
    }

    #[cfg_attr(mobile, allow(dead_code))]
    pub fn vps(code: VpsErrorCode, message: impl Into<String>) -> Self {
        Self::Vps { code, message: message.into() }
    }

    #[cfg_attr(desktop, allow(dead_code))]
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::Unsupported { message: message.into() }
    }

    pub fn from_rpc(error: &serde_json::Value) -> Self {
        let code = error.get("code").and_then(serde_json::Value::as_i64).and_then(|c| i32::try_from(c).ok()).unwrap_or(RPC_INTERNAL);
        let message = error.get("message").and_then(serde_json::Value::as_str).unwrap_or("Hive5 Core error").to_string();
        let reason = error.get("data").and_then(|d| d.get("reason")).and_then(serde_json::Value::as_str).map(String::from);
        Self::Core { code, reason, message }
    }

    pub fn message(&self) -> &str {
        match self {
            Self::CoreUnavailable { message }
            | Self::Core { message, .. }
            | Self::Protocol { message }
            | Self::InvalidArgument { message }
            | Self::NotAllowed { message }
            | Self::Timeout { message }
            | Self::Io { message }
            | Self::Network { message }
            | Self::Update { message }
            | Self::Unsupported { message }
            | Self::Vps { message, .. } => message,
        }
    }
}

impl From<std::io::Error> for CommandError {
    fn from(e: std::io::Error) -> Self {
        Self::io(e.to_string())
    }
}

pub type CommandResult<T> = Result<T, CommandError>;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serializes_as_a_tagged_object() {
        assert_eq!(serde_json::to_value(CommandError::timeout("too long")).unwrap(), json!({"kind": "Timeout", "message": "too long"}));
        let core = CommandError::Core { code: -32001, reason: Some("session_not_found".into()), message: "No such session".into() };
        assert_eq!(serde_json::to_value(core).unwrap(), json!({"kind": "Core", "code": -32001, "reason": "session_not_found", "message": "No such session"}));
    }

    #[test]
    fn maps_daemon_rpc_errors() {
        let e = CommandError::from_rpc(&json!({"code": -32002, "message": "You are not the controller", "data": {"reason": "not_controller"}}));
        assert_eq!(e, CommandError::Core { code: -32002, reason: Some("not_controller".into()), message: "You are not the controller".into() });
        let odd = CommandError::from_rpc(&json!({"code": 99_999_999_999_i64}));
        assert_eq!(odd, CommandError::Core { code: RPC_INTERNAL, reason: None, message: "Hive5 Core error".into() });
        assert_eq!(odd.message(), "Hive5 Core error");
    }
}
