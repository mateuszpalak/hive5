use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use specta::Type;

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
    pub percent: u8,
    pub plugged: bool,
    pub charging: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HostMetrics {
    pub cpu_percent: f32,
    pub cpu_count: u32,
    #[specta(type = f64)]
    pub memory_used: u64,
    #[specta(type = f64)]
    pub memory_total: u64,
    pub battery: Option<HostBattery>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Preview,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AppUpdateMethod {
    InApp,
    #[cfg_attr(mobile, allow(dead_code))]
    Pacman,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub version: String,
    pub notes: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum LocalServerStatus {
    DockerMissing,
    ComposeMissing,
    DockerNotRunning { detail: Option<String> },
    NotSetUp,
    Stopped { port: u16 },
    Starting { url: String, port: u16 },
    Running { url: String, port: u16 },
    Unhealthy { url: String, port: u16, detail: Option<String> },
    Error { message: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TailscalePeer {
    pub name: String,
    pub dns_name: Option<String>,
    pub ips: Vec<String>,
    pub os: String,
    pub online: bool,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleStatus {
    pub installed: bool,
    pub running: bool,
    pub logged_in: bool,
    pub backend_state: Option<String>,
    pub tailnet: Option<String>,
    pub magic_dns_suffix: Option<String>,
    pub self_node: Option<TailscalePeer>,
    pub peers: Vec<TailscalePeer>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VpsHostKey {
    pub key_type: String,
    pub fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum VpsLoginCheck {
    NotChecked,
    Ok,
    Failed { code: crate::error::VpsErrorCode, message: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VpsProbe {
    pub target: String,
    pub host_pattern: String,
    pub keys: Vec<VpsHostKey>,
    pub trusted: bool,
    pub trusted_by_user_file: bool,
    pub key_changed: bool,
    pub login: VpsLoginCheck,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VpsInstallArgs {
    pub server_url: String,
    pub pairing_token: String,
    #[serde(default)]
    #[specta(optional)]
    pub name: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub tailscale_auth_key: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub install_deps: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VpsInstallResult {
    pub install_id: String,
    pub tail: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VpsServerInstallArgs {
    #[serde(default)]
    #[specta(optional)]
    pub public_url: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub install_docker: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VpsServerInstallResult {
    pub install_id: String,
    pub server_url: String,
    pub tail: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct CoreSettings {
    pub keep_running: bool,
    pub share_device: bool,
    pub server: Option<String>,
}

impl Default for CoreSettings {
    fn default() -> Self {
        Self { keep_running: true, share_device: false, server: None }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreInfo {
    pub installed: bool,
    pub connected: bool,
    pub socket: String,
    pub state_dir: String,
    pub sidecar: Option<String>,
    pub version: Option<String>,
    pub daemon_id: Option<String>,
    pub capabilities: Vec<String>,
    pub error: Option<String>,
    pub settings: CoreSettings,
}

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

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunnerConfigureInput {
    pub server: String,
    #[serde(default)]
    #[specta(optional)]
    pub device_token: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub projects: Option<BTreeMap<String, Option<String>>>,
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
pub struct RepoCloneInput {
    pub repo_id: String,
    pub url: String,
    #[serde(default)]
    #[specta(optional)]
    pub branch: Option<String>,
    pub dir: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepoCloneStarted {
    pub clone_id: String,
    pub dir: String,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum AttachMode {
    Observe,
    Control,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalDecision {
    Allow,
    Deny,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceHerdrSettings {
    pub export: bool,
    pub import: bool,
}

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreRunnerInfo {
    pub state: CoreRunnerState,
    pub server: Option<String>,
    pub device_id: Option<String>,
    pub last_error: Option<String>,
    pub connected_at: Option<String>,
    pub active_runs: u32,
    #[serde(default)]
    pub projects: BTreeMap<String, String>,
    #[serde(default)]
    pub repos: BTreeMap<String, String>,
    #[serde(default)]
    pub max_concurrent_runs: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CoreSessionKind {
    Agent,
    Terminal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CoreSessionStatus {
    Working,
    Blocked,
    Done,
    Idle,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CoreSessionLifecycle {
    Starting,
    Running,
    Suspended,
    Exited,
}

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
    #[serde(default)]
    pub terminal: Option<CoreTerminalInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct CoreScreenCursor {
    pub row: u16,
    pub col: u16,
    pub visible: bool,
}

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreAttachment {
    pub attachment_id: String,
    pub session: LocalCoreSession,
    pub screen: Option<CoreScreen>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum HerdrFlavor {
    Core,
    Legacy,
}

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalHerdrStatus {
    pub settings: DeviceHerdrSettings,
    pub available: bool,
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

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum CompanionSize {
    #[default]
    Small,
    Medium,
}

impl CompanionSize {
    pub const fn logical_px(self) -> f64 {
        match self {
            Self::Small => 88.0,
            Self::Medium => 120.0,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct CompanionSettings {
    pub enabled: bool,
    pub size: CompanionSize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompanionLook {
    pub name: String,
    pub avatar: Option<String>,
    pub attention: bool,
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
