//! Types that cross the webview ↔ Rust boundary (PLQ-423). Every command argument and result is
//! one of these (or a primitive); `specta` turns them into `apps/web/src/platform/bindings.ts`.
//!
//! - **Inputs** (`Deserialize`) reject unknown fields, so a typo in the web UI fails loudly.
//! - **Daemon replies** are the subset of the hive5-core protocol (`crates/hive5-core/src/types.rs`,
//!   `docs/HIVE5-CORE.md`) the UI reads. They ignore fields they don't list, so a daemon that adds
//!   fields stays compatible; a reply missing a required field becomes `CommandError::Protocol`.
//!   They are a consumer's view of the protocol, not its definition: hive5-core stays the source
//!   of truth and its schema lives in `crates/hive5-core/schema/hive5-core.openrpc.json`.
//!
//! Large integers: specta refuses to export 64-bit integers (JavaScript numbers lose precision
//! above 2^53). Byte counts are exported as `number` explicitly; everything else uses ≤ 32 bits.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use specta::Type;

// ---------------------------------------------------------------------------------------------
// keychain
// ---------------------------------------------------------------------------------------------

/// Keychain entries the web UI may read and write. Everything else (e.g. `runner.deviceToken`,
/// which only the Rust side hands to hive5-core) cannot even be named by the webview.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum SecureKey {
    #[serde(rename = "session.token")]
    SessionToken,
}

impl SecureKey {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SessionToken => "session.token",
        }
    }
}

// ---------------------------------------------------------------------------------------------
// this computer
// ---------------------------------------------------------------------------------------------

/// Name and OS of this computer (prefills the device name when pairing).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalDeviceInfo {
    pub hostname: Option<String>,
    pub os: String,
    pub arch: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HostBattery {
    /// 0..=100
    pub percent: u8,
    /// on external power (charging, full or held at a limit)
    pub plugged: bool,
    pub charging: bool,
}

/// Load of this computer for the status bar.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HostMetrics {
    /// average over all cores, 0..=100
    pub cpu_percent: f32,
    pub cpu_count: u32,
    /// bytes in use (total minus what the OS can hand out right away)
    #[specta(type = f64)]
    pub memory_used: u64,
    /// bytes
    #[specta(type = f64)]
    pub memory_total: u64,
    /// null on desktops without a battery (and on Windows for now)
    pub battery: Option<HostBattery>,
}

/// "Update channel" chosen in Settings → App (PLQ-436); a closed enum.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Preview,
}

/// An app update found by `app_update_check`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub version: String,
    pub notes: String,
}

// ---------------------------------------------------------------------------------------------
// local Hive5 server through Docker (PLQ-526, local_server.rs)
// ---------------------------------------------------------------------------------------------

/// State of the Hive5 server this app runs on this computer through Docker (`local_server_status`).
/// A closed set: the first-run wizard (PLQ-527) branches on `state`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum LocalServerStatus {
    /// No `docker` (or `podman`) CLI found on this computer.
    DockerMissing,
    /// The CLI exists but has no `compose` subcommand (the compose plugin is missing).
    ComposeMissing,
    /// The CLI cannot reach its engine: Docker Desktop / OrbStack / Colima not started, or no
    /// permission to use the socket. `detail` is the CLI's last error line (no secrets).
    DockerNotRunning { detail: Option<String> },
    /// This app has never started a local server here (no `.env` yet).
    NotSetUp,
    /// Set up, but the containers are stopped (data is kept).
    Stopped { port: u16 },
    /// `local_server_start` is running (pulling the image, creating containers) or the server's
    /// healthcheck has not passed yet.
    Starting { url: String, port: u16 },
    /// The server answers its healthcheck.
    Running { url: String, port: u16 },
    /// The containers exist but the server is not healthy (failing healthcheck, exited,
    /// restarting).
    Unhealthy { url: String, port: u16, detail: Option<String> },
    /// The state could not be determined (unexpected `docker compose` output, I/O error).
    Error { message: String },
}

// ---------------------------------------------------------------------------------------------
// runner on a VPS over SSH, local Tailscale (PLQ-533, vps.rs / tailscale.rs)
// ---------------------------------------------------------------------------------------------

/// One machine of the local tailnet (`tailscale status --json`, `Self` or a `Peer` entry).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TailscalePeer {
    /// `HostName` (the machine's own host name)
    pub name: String,
    /// MagicDNS name without the trailing dot (`vps.example-a.ts.net`); null without MagicDNS
    pub dns_name: Option<String>,
    /// tailnet addresses (`100.x.y.z`, `fd7a:115c:a1e0::...`)
    pub ips: Vec<String>,
    /// `linux`, `macOS`, `windows`, ... as Tailscale reports it
    pub os: String,
    pub online: bool,
    /// ACL tags (`tag:server`)
    pub tags: Vec<String>,
}

/// Tailscale on this computer (`tailscale_status`). Needs no Tailscale account or API key: it reads
/// the local client.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleStatus {
    /// a `tailscale` CLI was found (PATH, the macOS app, the usual install locations)
    pub installed: bool,
    /// `BackendState` is `Running`: connected to the tailnet
    pub running: bool,
    /// logged in (`Running`, `Starting`, `Stopped` after `tailscale down`, `NeedsMachineAuth`)
    pub logged_in: bool,
    /// the daemon's `BackendState` (`Running`, `NeedsLogin`, `Stopped`, ...); null when it did not answer
    pub backend_state: Option<String>,
    /// tailnet name (`CurrentTailnet.Name`)
    pub tailnet: Option<String>,
    pub magic_dns_suffix: Option<String>,
    /// this computer
    pub self_node: Option<TailscalePeer>,
    /// the other machines, online first, then by name
    pub peers: Vec<TailscalePeer>,
    /// why the status is incomplete (daemon not running, unexpected output); never an error
    pub detail: Option<String>,
}

/// One host key the VPS offers (`ssh-keyscan`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VpsHostKey {
    /// `ssh-ed25519`, `ecdsa-sha2-nistp256`, `ssh-rsa`
    pub key_type: String,
    /// `SHA256:<base64>` as `ssh-keygen -l` and ssh's first-connection prompt show it
    pub fingerprint: String,
}

/// Whether key login works (`ssh -o BatchMode=yes ... true`); only checked for a trusted host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum VpsLoginCheck {
    /// the host key is not trusted yet: nothing was sent to the host beyond the key scan
    NotChecked,
    /// logged in with a key and ran `true`
    Ok,
    /// login failed; `code` says why (`authFailed`, `hostKeyMismatch`, `hostUnreachable`, ...)
    Failed { code: crate::error::VpsErrorCode, message: String },
}

/// What `vps_probe` learned about a host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VpsProbe {
    /// the host as validated (`user@host:port`, the parts that were given)
    pub target: String,
    /// the known_hosts pattern of the host (`host`, or `[host]:port` for another port than 22)
    pub host_pattern: String,
    /// the keys the host offers now
    pub keys: Vec<VpsHostKey>,
    /// one of these keys is in the app's known_hosts
    pub trusted: bool,
    /// one of these keys is in the user's `~/.ssh/known_hosts` (ssh trusts it too)
    pub trusted_by_user_file: bool,
    /// the app's known_hosts has keys for this host, but none of the ones it offers now
    pub key_changed: bool,
    pub login: VpsLoginCheck,
}

/// Arguments of the runner installer from the server: `RunnerInstallArgs` of
/// `packages/contracts/src/runner-install.ts` (PLQ-532), which the web app checks with
/// `runnerInstallArgsSchema` before calling, plus the app's own `installDeps`. Validated again in Rust before anything reaches a
/// shell (`vps::InstallPlan`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VpsInstallArgs {
    /// the Hive5 server the runner pairs with: `https://...`, or `http://` on a private network
    pub server_url: String,
    /// one-time runner pairing token `hive_rpt_...` (D48); sent over ssh's stdin, never in an argv
    pub pairing_token: String,
    /// device name (letters, digits, spaces, `. _ -`)
    #[serde(default)]
    #[specta(optional)]
    pub name: Option<String>,
    /// Tailscale auth key `tskey-auth-...`: join the tailnet first; sent over stdin like the token
    #[serde(default)]
    #[specta(optional)]
    pub tailscale_auth_key: Option<String>,
    /// pass `--install-deps` to runner.sh: install missing git, bubblewrap and the Claude Code CLI
    /// (PLQ-584, "this host as a runner"); not part of the server's `RunnerInstallArgs`
    #[serde(default)]
    #[specta(optional)]
    pub install_deps: Option<bool>,
}

/// A finished runner install (`vps_install_runner`); failures are `CommandError::Vps`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VpsInstallResult {
    pub install_id: String,
    /// the last lines of the installer's output (token and auth key masked)
    pub tail: Vec<String>,
}

/// What "Set up on your own server (VPS)" installs over SSH (PLQ-588, D64): `server.sh` on the
/// host, and how this computer reaches the new server. Validated again in Rust before anything
/// reaches a shell (`server_ssh::ServerPlan`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VpsServerInstallArgs {
    /// the server's own `https://` address (a reverse proxy the person runs in front of
    /// 127.0.0.1:3000); null: publish it on the tailnet with `tailscale serve` (HTTPS)
    #[serde(default)]
    #[specta(optional)]
    pub public_url: Option<String>,
    /// pass `--install-docker` to server.sh (only when the person ticked it, D64 d1)
    #[serde(default)]
    #[specta(optional)]
    pub install_docker: Option<bool>,
}

/// A finished server install (`vps_install_server`); failures are `CommandError::Vps`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VpsServerInstallResult {
    pub install_id: String,
    /// the address the app connects to: the public URL given, or `https://<host>.<tailnet>.ts.net`
    pub server_url: String,
    /// the last lines of the installer's output (any setup token masked)
    pub tail: Vec<String>,
}

// ---------------------------------------------------------------------------------------------
// Hive5 Core: app-side state
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct CoreSettings {
    /// "Keep running in the background after closing the app" (default on)
    pub keep_running: bool,
    /// "Share this device": start the runner with the stored device token
    pub share_device: bool,
    /// Hive5 server the device token belongs to
    pub server: Option<String>,
}

impl Default for CoreSettings {
    fn default() -> Self {
        Self { keep_running: true, share_device: false, server: None }
    }
}

/// Daemon availability, connection, version and the app's core settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreInfo {
    /// a hive5-core binary is available (bundled sidecar or on PATH)
    pub installed: bool,
    pub connected: bool,
    pub socket: String,
    pub state_dir: String,
    pub sidecar: Option<String>,
    pub version: Option<String>,
    pub daemon_id: Option<String>,
    pub error: Option<String>,
    pub settings: CoreSettings,
}

/// `claude auth status --json` of this computer.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalClaudeStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub logged_in: bool,
    pub email: Option<String>,
    pub plan: Option<String>,
    pub organization: Option<String>,
    pub auth_method: Option<String>,
    pub error: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// Hive5 Core: command inputs
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunnerConfigureInput {
    pub server: String,
    /// a token from a pairing that just finished (stored in the OS keychain); omitted = the stored one
    #[serde(default)]
    #[specta(optional)]
    pub device_token: Option<String>,
    /// project id → local repository path (null removes the mapping)
    #[serde(default)]
    #[specta(optional)]
    pub projects: Option<BTreeMap<String, Option<String>>>,
    /// project repository id → local repository path (null removes the mapping; PLQ-455)
    #[serde(default)]
    #[specta(optional)]
    pub repos: Option<BTreeMap<String, Option<String>>>,
    #[serde(default)]
    #[specta(optional)]
    pub enable: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub max_concurrent_runs: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TerminalStartInput {
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    #[serde(default)]
    #[specta(optional)]
    pub name: Option<String>,
}

/// `observe` only watches, `control` may type (one controller at a time).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum AttachMode {
    Observe,
    Control,
}

/// Answer to a tool approval of a local session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalDecision {
    Allow,
    Deny,
}

/// herdr integration on a device (`DeviceHerdrSettings` in `@hive/contracts`). Also part of the
/// daemon's `herdr.status` reply, so unknown fields are ignored rather than rejected.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceHerdrSettings {
    /// show Hive5 sessions in herdr ("Show sessions in herdr")
    pub export: bool,
    /// show herdr sessions in Hive5 ("Show sessions from herdr")
    pub import: bool,
}

// ---------------------------------------------------------------------------------------------
// Hive5 Core: daemon replies (subset of crates/hive5-core/src/types.rs)
// ---------------------------------------------------------------------------------------------

/// `CoreRunnerState` in `@hive/contracts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum CoreRunnerState {
    Disabled,
    Connecting,
    Online,
    Offline,
    Unauthorized,
    Revoked,
}

/// `CoreRunnerInfo` in `@hive/contracts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreRunnerInfo {
    pub state: CoreRunnerState,
    pub server: Option<String>,
    pub device_id: Option<String>,
    pub last_error: Option<String>,
    pub connected_at: Option<String>,
    pub active_runs: u32,
    /// project id → local repository path (runner config; the primary repository's fallback since PLQ-455)
    #[serde(default)]
    pub projects: BTreeMap<String, String>,
    /// project repository id → local repository path (runner config, PLQ-455)
    #[serde(default)]
    pub repos: BTreeMap<String, String>,
    /// how many runs the device takes at once (absent from an older daemon)
    #[serde(default)]
    pub max_concurrent_runs: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CoreSessionKind {
    Agent,
    Terminal,
}

/// `CoreSessionStatus` in `@hive/contracts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CoreSessionStatus {
    Working,
    Blocked,
    Done,
    Idle,
    Error,
}

/// `CoreSessionLifecycle` in `@hive/contracts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CoreSessionLifecycle {
    Starting,
    Running,
    Suspended,
    Exited,
}

/// A tool approval a local session waits for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CorePendingApproval {
    pub request_id: String,
    pub tool: String,
    pub title: String,
    #[serde(default)]
    pub detail: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreTerminalInfo {
    pub cols: u16,
    pub rows: u16,
    #[serde(default)]
    pub controller: Option<String>,
    #[serde(default)]
    pub exit_code: Option<i32>,
}

/// A session of the local daemon (subset of `CoreSession`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalCoreSession {
    pub id: String,
    pub kind: CoreSessionKind,
    pub name: Option<String>,
    #[serde(default)]
    pub labels: BTreeMap<String, String>,
    pub status: CoreSessionStatus,
    #[serde(default)]
    pub status_reason: Option<String>,
    pub lifecycle: CoreSessionLifecycle,
    pub cwd: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub pending_approvals: Vec<CorePendingApproval>,
    /// terminal sessions only
    #[serde(default)]
    pub terminal: Option<CoreTerminalInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CoreScreenCursor {
    pub row: u16,
    pub col: u16,
    pub visible: bool,
}

/// Text screen of a terminal session (vt100 state).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreScreen {
    pub cols: u16,
    pub rows: u16,
    pub lines: Vec<String>,
    pub cursor: CoreScreenCursor,
    #[serde(default)]
    pub title: Option<String>,
}

/// `session.attach` reply.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreAttachment {
    pub attachment_id: String,
    pub session: LocalCoreSession,
    pub screen: Option<CoreScreen>,
}

/// `core` = herdr core (`hc`, the Herdr app), `legacy` = herdr TUI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum HerdrFlavor {
    Core,
    Legacy,
}

/// One herdr socket the local daemon found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalHerdrProbe {
    pub name: String,
    pub flavor: HerdrFlavor,
    pub socket: String,
    pub ok: bool,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

/// `herdr.status` of the local daemon (docs/HIVE5-CORE.md §17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalHerdrStatus {
    pub settings: DeviceHerdrSettings,
    pub available: bool,
    /// null on hive5-core builds older than herdr core support (the UI asks to update)
    pub probes: Option<Vec<LocalHerdrProbe>>,
    #[serde(default)]
    pub export_target: Option<String>,
    #[serde(default)]
    pub searched: Vec<String>,
    pub exported: u32,
    pub imported: u32,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_the_session_token_is_nameable() {
        assert_eq!(serde_json::from_value::<SecureKey>(json!("session.token")).unwrap(), SecureKey::SessionToken);
        assert_eq!(SecureKey::SessionToken.as_str(), "session.token");
        assert!(serde_json::from_value::<SecureKey>(json!("runner.deviceToken")).is_err());
        assert!(serde_json::from_value::<SecureKey>(json!("anything")).is_err());
    }

    #[test]
    fn inputs_reject_unknown_fields() {
        let ok: RunnerConfigureInput =
            serde_json::from_value(json!({"server": "https://h", "projects": {"p1": "/repo", "p2": null}, "repos": {"r1": null}})).unwrap();
        assert_eq!(ok.projects.unwrap().get("p2"), Some(&None));
        assert_eq!(ok.repos.unwrap().get("r1"), Some(&None));
        assert!(serde_json::from_value::<RunnerConfigureInput>(json!({"server": "https://h", "command": "rm -rf /"})).is_err());
        assert!(serde_json::from_value::<TerminalStartInput>(json!({"cwd": "/r", "cols": 80, "rows": 24, "command": ["sh"]})).is_err());
    }

    /// A real `session.attach` reply of hive5-core (all fields, including ones the UI ignores).
    #[test]
    fn reads_daemon_replies_and_ignores_extra_fields() {
        let reply = json!({
            "attachmentId": "att_1",
            "session": {
                "id": "s1", "kind": "terminal", "name": "Terminal", "labels": {"hive.source": "desktop"},
                "status": "idle", "statusReason": null, "lifecycle": "running", "cwd": "/repo", "pid": 42,
                "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:01Z", "endedAt": null, "lastSeq": 9_007_199_254_740_993_u64,
                "isolation": {"uid": null, "sandbox": "none", "envKeys": []},
                "pendingApprovals": [],
                "agent": null,
                "terminal": {"command": ["zsh"], "cols": 100, "rows": 30, "title": null, "exitCode": null, "controller": "c1"}
            },
            "screen": {"cols": 100, "rows": 30, "lines": ["$ "], "cursor": {"row": 0, "col": 2, "visible": true}, "title": null, "outputSeq": 3}
        });
        let a: CoreAttachment = serde_json::from_value(reply).unwrap();
        assert_eq!(a.session.terminal.as_ref().and_then(|t| t.controller.as_deref()), Some("c1"));
        assert_eq!(a.screen.map(|s| s.cursor.col), Some(2));
        let runner: CoreRunnerInfo = serde_json::from_value(
            json!({"state": "online", "server": "https://h", "deviceId": "d1", "lastError": null, "connectedAt": null, "activeRuns": 1, "projects": {"p1": "/repo"}}),
        )
        .unwrap();
        assert_eq!(runner.state, CoreRunnerState::Online);
        assert!(serde_json::from_value::<CoreRunnerInfo>(json!({"state": "online"})).is_err(), "missing fields are a protocol error");
    }

    #[test]
    fn herdr_status_of_an_old_daemon_has_no_probes() {
        let s: LocalHerdrStatus = serde_json::from_value(
            json!({"settings": {"export": true, "import": false}, "available": false, "endpoints": [], "exported": 0, "imported": 0, "lastError": null}),
        )
        .unwrap();
        assert!(s.probes.is_none() && s.settings.export);
    }
}
