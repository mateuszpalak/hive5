//! The one error type every Tauri command returns (PLQ-423).
//!
//! It crosses the IPC boundary as a tagged object, `{ "kind": "Timeout", "message": "…" }`, and
//! is generated into `apps/web/src/platform/bindings.ts` as a discriminated union, so the web UI
//! branches on `kind` instead of parsing strings. `message` is English (the base language, D42),
//! or the daemon's own message, and never carries a secret. The web UI shows it inside its own
//! translated text for some kinds (`commandErrorMessage` in `apps/web/src/platform/commands.ts`).

use serde::Serialize;
use specta::Type;

/// JSON-RPC code the daemon uses for an internal error (fallback for out-of-range codes).
const RPC_INTERNAL: i32 = -32603;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type, thiserror::Error)]
#[serde(tag = "kind")]
pub enum CommandError {
    /// Hive5 Core is not installed, not running, the connection dropped, or this platform has
    /// no local daemon (mobile).
    #[error("{message}")]
    CoreUnavailable { message: String },
    /// The daemon answered with a JSON-RPC error. `reason` is its stable `data.reason`
    /// (docs/HIVE5-CORE.md §3), e.g. `session_not_found`, `not_controller`.
    #[error("{message}")]
    Core { code: i32, reason: Option<String>, message: String },
    /// The daemon answered, but not in the shape this app version expects.
    #[error("{message}")]
    Protocol { message: String },
    /// An argument failed validation in Rust (bad URL, path outside a repository, too long…).
    #[error("{message}")]
    InvalidArgument { message: String },
    /// The webview asked for something it may not have (keychain key, URL scheme…).
    #[error("{message}")]
    NotAllowed { message: String },
    /// No answer in time (daemon call, server probe).
    #[error("{message}")]
    Timeout { message: String },
    /// Local I/O: files, keychain, sockets, dialogs, spawning processes.
    #[error("{message}")]
    Io { message: String },
    /// Reaching a Hive5 server over the network failed (first-run probe).
    #[error("{message}")]
    Network { message: String },
    /// Checking for, downloading or installing an app update failed.
    #[error("{message}")]
    Update { message: String },
    /// The feature does not exist on this platform (mobile).
    #[cfg_attr(desktop, allow(dead_code))]
    #[error("{message}")]
    Unsupported { message: String },
    /// Probing a VPS, trusting its host key, installing the runner or reading a server's setup
    /// token over SSH failed (PLQ-533, `vps.rs`; PLQ-585, `setup_token_ssh.rs`). `code` is a closed
    /// set the UI branches on; `message` is English detail with the pairing token, the Tailscale
    /// auth key and any setup token masked.
    #[error("{message}")]
    Vps { code: VpsErrorCode, message: String },
}

/// Why a VPS command failed (`CommandError::Vps`). A closed set: the web UI maps each code to its
/// own text and, for `sudoPasswordRequired`, falls back to the copy-paste install command.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VpsErrorCode {
    /// No `ssh` client on this computer.
    SshMissing,
    /// No `ssh-keyscan` (part of OpenSSH) on this computer.
    KeyscanMissing,
    /// The host is not `[user@]host[:port]` with a hostname, IPv4, `[IPv6]` or MagicDNS name.
    InvalidHost,
    /// The install arguments failed validation (server URL, pairing token, name, auth key).
    InvalidArgs,
    /// The host did not answer (DNS, refused, timeout) or offered no host key.
    HostUnreachable,
    /// The host key is not trusted yet: confirm its fingerprint first (`vps_trust_host`).
    HostKeyUnknown,
    /// The host now offers a different key than the trusted one, or the fingerprint the user
    /// confirmed is not among the keys the host offers.
    HostKeyMismatch,
    /// Key login was refused (no key in the agent / `~/.ssh` accepted). Passwords are never used.
    AuthFailed,
    /// `sudo -n` needs a password on the VPS: use the copy-paste command instead.
    SudoPasswordRequired,
    /// The VPS user is not root and has no `sudo`.
    SudoMissing,
    /// The VPS has no `curl`.
    CurlMissing,
    /// The VPS could not download the runner installer (`runner.sh`) or `hive5-core` from
    /// hive5.run: not published there (yet), or not reachable from the VPS (PLQ-584). Nothing was
    /// installed and the pairing token was not used.
    InstallerUnavailable,
    /// The server rejected the one-time pairing token (invalid, expired, used): mint a new one.
    PairingTokenRejected,
    /// runner.sh could not join the tailnet with the one-time auth key (exit 5: expired or used
    /// key, Tailscale missing or `tailscaled` not running).
    TailscaleJoinFailed,
    /// Another runner install is already running in this app.
    AlreadyRunning,
    /// The user cancelled the install.
    Cancelled,
    /// The command did not finish in time.
    Timeout,
    /// ssh failed for another reason (see `message`).
    SshFailed,
    /// The installer on the VPS failed (see `message`: its last lines, secrets masked).
    InstallFailed,
    /// Reading the setup token over SSH (PLQ-585): no running Hive5 server on that host (in that
    /// directory, when one was given).
    NoHive5Server,
    /// Reading the setup token: the server already has its first admin, so there is no token to read.
    AlreadySetUp,
    /// Reading the setup token: neither the server's settings nor its log have one.
    SetupTokenNotFound,
    /// Reading the setup token: several Hive5 servers run on that host; name the install directory.
    SeveralServers,
    /// Reading the setup token: the Hive5 server is stopped or not answering yet.
    ServerNotReady,
    /// Installing the server over SSH (PLQ-588): Docker or its compose plugin is missing and
    /// "Install Docker" was not ticked (`server.sh --install-docker` runs only when asked, D64 d1).
    DockerMissing,
    /// Installing the server with a tailnet address: Tailscale is not installed, not running or
    /// not logged in on the host.
    TailscaleUnavailable,
    /// Installing the server with a tailnet address: the tailnet has no HTTPS certificates
    /// (enable HTTPS in the Tailscale admin console, DNS page).
    TailscaleHttpsDisabled,
    /// Installing the server with a tailnet address: `tailscale serve` on the host already
    /// publishes something else; the app does not replace it.
    TailscaleServeBusy,
    /// Installing the server with a tailnet address: `tailscale serve` failed (see `message`).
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

    #[cfg_attr(mobile, allow(dead_code))] // desktop only (vps.rs)
    pub fn vps(code: VpsErrorCode, message: impl Into<String>) -> Self {
        Self::Vps { code, message: message.into() }
    }

    #[cfg_attr(desktop, allow(dead_code))] // mobile builds only
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::Unsupported { message: message.into() }
    }

    /// A JSON-RPC error object from the daemon (`{code, message, data: {reason}}`).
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
