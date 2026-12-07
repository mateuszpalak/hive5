//! Protocol types: the Rust mirror of `packages/hive5-core-client/src/protocol.ts` and the
//! `Core*` vocabulary of `packages/contracts/src/core.ts`. Field names are camelCase on the wire.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL_VERSION: u32 = 1;
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Max bytes of one NDJSON line (both directions).
pub const MAX_LINE_BYTES: usize = 8 * 1024 * 1024;

pub type Labels = BTreeMap<String, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SessionKind {
    Agent,
    Terminal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    Working,
    Blocked,
    Done,
    Idle,
    Error,
}

impl SessionStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Working => "working",
            Self::Blocked => "blocked",
            Self::Done => "done",
            Self::Idle => "idle",
            Self::Error => "error",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Lifecycle {
    Starting,
    Running,
    Suspended,
    Exited,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PermissionMode {
    ReadOnly,
    #[default]
    AskFirst,
    Full,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    pub input_tokens: f64,
    pub output_tokens: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_read_tokens: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_write_tokens: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
}

impl TokenUsage {
    /// Sum two usages (a Hive5 turn may span several CLI results when steered).
    pub fn add(&self, other: &TokenUsage) -> TokenUsage {
        let opt = |a: Option<f64>, b: Option<f64>| match (a, b) {
            (None, None) => None,
            (a, b) => Some(a.unwrap_or(0.0) + b.unwrap_or(0.0)),
        };
        TokenUsage {
            input_tokens: self.input_tokens + other.input_tokens,
            output_tokens: self.output_tokens + other.output_tokens,
            cache_read_tokens: opt(self.cache_read_tokens, other.cache_read_tokens),
            cache_write_tokens: opt(self.cache_write_tokens, other.cache_write_tokens),
            cost_usd: opt(self.cost_usd, other.cost_usd),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProviderLimitWindow {
    pub id: String,
    pub label: String,
    pub used_percent: Option<f64>,
    pub resets_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProviderLimits {
    pub provider: String,
    pub windows: Vec<ProviderLimitWindow>,
    pub fetched_at: String,
    pub stale: bool,
}

/// Normalized Claude stream item (`AgentRunEvent` minus `status` / `done`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    TextDelta {
        text: String,
    },
    Message {
        text: String,
    },
    Thinking {
        text: String,
    },
    ToolUse {
        id: String,
        name: String,
        input: Value,
    },
    ToolResult {
        id: String,
        output: Value,
        #[serde(rename = "isError")]
        is_error: bool,
    },
    ApprovalRequest {
        #[serde(rename = "requestId")]
        request_id: String,
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    },
    Usage {
        usage: TokenUsage,
    },
    RateLimit {
        limits: ProviderLimits,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoreApproval {
    pub request_id: String,
    pub session_id: String,
    pub tool: String,
    pub input: Value,
    pub tool_use_id: Option<String>,
    pub title: String,
    pub detail: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoreAgentInfo {
    /// `codex` for Codex sessions; absent = Claude
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    pub model: Option<String>,
    pub permission_mode: PermissionMode,
    pub claude_session_id: Option<String>,
    pub turns: u32,
    pub turn_in_progress: bool,
    pub queued: u32,
    pub usage: Option<TokenUsage>,
    pub last_result: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoreTerminalInfo {
    pub command: Vec<String>,
    pub cols: u16,
    pub rows: u16,
    pub title: Option<String>,
    pub exit_code: Option<i64>,
    pub controller: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoreIsolationApplied {
    pub uid: Option<u32>,
    pub sandbox: String,
    pub env_keys: Vec<String>,
    /// how the CPU / memory / pids limits are enforced (§9.5): `none` = rlimits only
    #[serde(default)]
    pub cgroup: CgroupKind,
}

/// Where a session's cgroup v2 limits live (§9.5, PLQ-552).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CgroupKind {
    /// no cgroup limits (not Linux, no cgroup v2, no delegation and no `systemd-run --user`, or off)
    #[default]
    None,
    /// a child cgroup in the daemon's delegated subtree (systemd `Delegate=yes`)
    Delegated,
    /// a transient `systemd-run --user --scope` unit per process
    SystemdScope,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoreSession {
    pub id: String,
    pub kind: SessionKind,
    pub name: Option<String>,
    pub labels: Labels,
    pub status: SessionStatus,
    pub status_reason: Option<String>,
    pub lifecycle: Lifecycle,
    pub cwd: String,
    pub pid: Option<u32>,
    pub created_at: String,
    pub updated_at: String,
    pub ended_at: Option<String>,
    pub last_seq: u64,
    pub isolation: CoreIsolationApplied,
    pub pending_approvals: Vec<CoreApproval>,
    pub agent: Option<CoreAgentInfo>,
    pub terminal: Option<CoreTerminalInfo>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CoreScreenCursor {
    pub row: u16,
    pub col: u16,
    pub visible: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoreScreen {
    pub cols: u16,
    pub rows: u16,
    pub lines: Vec<String>,
    pub cursor: CoreScreenCursor,
    pub title: Option<String>,
    pub output_seq: u64,
}

/// A journal event (`CoreEvent`). Its JSON Schema is the typed `protocol::TypedEvent`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreEvent {
    pub seq: u64,
    pub ts: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub data: Value,
}

// ---------------------------------------------------------------------------------------------
// Request params
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IsolationLimits {
    /// cgroup `memory.max` when cgroup limits are available, else `RLIMIT_AS` (0 = no limit)
    pub memory_mb: Option<u64>,
    /// cgroup `pids.max` when cgroup limits are available, else `RLIMIT_NPROC` (0 = no limit)
    pub max_processes: Option<u64>,
    pub open_files: Option<u64>,
    /// cgroup `cpu.max` in percent of one CPU (150 = 1.5 CPUs; 0 = no limit); ignored without cgroups
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_percent: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SandboxMode {
    #[default]
    None,
    Bwrap,
    // macOS Seatbelt (`sandbox-exec`, §9.10); `auto` does not pick it (desktop runner jobs ask for
    // it explicitly, PLQ-554)
    Seatbelt,
    Auto,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IsolationOptions {
    pub run_as_key: Option<String>,
    pub sandbox: Option<SandboxMode>,
    pub required: Option<bool>,
    pub writable_paths: Option<Vec<String>>,
    /// extra read-only paths inside the sandbox (PLQ-554): absolute, existing, never `/` and never
    /// a directory that holds the daemon's state dir; without a sandbox they change nothing
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub readable_paths: Option<Vec<String>>,
    /// `true` / absent = direct network, `false` = none inside bwrap, or a `NetworkPolicy` object
    pub network: Option<NetworkOption>,
    pub limits: Option<IsolationLimits>,
}

/// How a session reaches the network (docs/HIVE5-CORE.md §9.7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum NetworkMode {
    /// as before PLQ-550: the session's own network access (bwrap keeps `--share-net`)
    #[default]
    Direct,
    /// through the daemon's egress proxy with a domain allowlist (`HTTP(S)_PROXY`, `ALL_PROXY`);
    /// under bwrap without the host network, the proxy reached through a bridge (§9.8)
    Proxy,
    /// no network inside bwrap (same as `network: false`; without bwrap nothing changes)
    None,
}

/// `isolation.network` as an object: a mode and, for `proxy`, the allowlist.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NetworkPolicy {
    pub mode: NetworkMode,
    /// extra allowed domains (`example.com`, `*.example.com` = its subdomains); `proxy` only
    pub allow: Option<Vec<String>>,
    /// start from the built-in default allowlist (default true); `false` = only `allow`
    pub include_defaults: Option<bool>,
    /// `proxy` only (capability `egress-mcp`, PLQ-560): origins `http(s)://host[:port]` of the
    /// session's own HTTP MCP servers; each must be the origin of an `http` / `sse` URL in
    /// `agent.mcpServers`. The session reaches exactly these `host:port` pairs without an allowlist
    /// entry, also on loopback, private and CGNAT addresses (Hive5's tools on `127.0.0.1`, a LAN
    /// or a tailnet); under bwrap a loopback origin is bridged into the sandbox, under Seatbelt
    /// its port is allowed (at most 8)
    pub mcp_origins: Option<Vec<String>>,
}

/// `isolation.network`: the original boolean or a `NetworkPolicy` object.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum NetworkOption {
    Enabled(bool),
    Policy(NetworkPolicy),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInput {
    pub name: String,
    pub mime_type: String,
    pub path: Option<String>,
    pub data_base64: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SystemPromptMode {
    #[default]
    Append,
    Replace,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionSpec {
    /// `claude` (default) or `codex` (PLQ-427: `codex app-server`, docs/HIVE5-CORE.md §6.7)
    pub provider: Option<String>,
    /// Codex: CODEX_HOME of the session (server: per Hive5 user); absent = the user's ~/.codex
    pub codex_home: Option<String>,
    pub prompt: Option<String>,
    pub attachments: Option<Vec<AttachmentInput>>,
    pub system_prompt: Option<String>,
    pub system_prompt_mode: Option<SystemPromptMode>,
    pub model: Option<String>,
    #[serde(default)]
    pub permission_mode: PermissionMode,
    pub allowed_tools: Option<Vec<String>>,
    pub disallowed_tools: Option<Vec<String>>,
    /// name → MCP server config (`{type: http|sse|stdio, ...}`), passed through to `mcp.json`
    pub mcp_servers: Option<BTreeMap<String, Value>>,
    pub resume: Option<String>,
    pub max_turns: Option<u32>,
    pub claude_config_dir: Option<String>,
    pub idle_timeout_sec: Option<u64>,
    pub recovery_prompt: Option<String>,
    /// Claude Code setting sources to load (`user`, `project`, `local`); default `["user"]`:
    /// a repository's `.claude/settings*.json` (hooks, permission rules, env) is never loaded
    /// unless asked for. `[]` = no settings files at all.
    pub setting_sources: Option<Vec<String>>,
    /// local Claude Code plugin dirs (e.g. the Hive5 skills of an agent), inside the workspace roots
    pub plugin_dirs: Option<Vec<String>>,
    /// guard hooks (Hive5 PLAN §15.1 p.4): installed as command hooks of a `--settings` file in
    /// the session's directory (`hive5-core hook`)
    pub guards: Option<GuardSpec>,
}

/// Guard hooks of an agent session (same wire format as the server's `RunGuardSpec`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GuardSpec {
    /// Stop with unfinished TODOs sends the agent back (max `maxPerPrompt` per prompt)
    pub todo_continuation: Option<GuardTodo>,
    /// chat run: the turn cannot end without an answer
    pub reply_guard: Option<bool>,
    /// after compaction: task, acceptance criteria and TODO state again
    pub reinject: Option<GuardReinject>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GuardTodo {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub max_per_prompt: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GuardReinject {
    #[serde(default)]
    pub enabled: bool,
    pub context: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSessionSpec {
    pub command: Option<Vec<String>>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    pub scrollback: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionStartParams {
    pub kind: String,
    pub name: Option<String>,
    pub labels: Option<Labels>,
    pub cwd: String,
    pub env: Option<BTreeMap<String, String>>,
    pub isolation: Option<IsolationOptions>,
    pub idempotency_key: Option<String>,
    pub agent: Option<AgentSessionSpec>,
    pub terminal: Option<TerminalSessionSpec>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SendMode {
    Queue,
    #[default]
    Steer,
    Interrupt,
}

impl SendMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queue => "queue",
            Self::Steer => "steer",
            Self::Interrupt => "interrupt",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionSendParams {
    pub session_id: String,
    pub text: String,
    pub mode: Option<SendMode>,
    pub attachments: Option<Vec<AttachmentInput>>,
    pub enter: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EventFilter {
    pub from_seq: Option<u64>,
    pub session_ids: Option<Vec<String>>,
    pub labels: Option<Labels>,
    pub types: Option<Vec<String>>,
}

impl EventFilter {
    /// Does the event match (labels = the session's labels, when known)?
    pub fn matches(&self, event: &CoreEvent, labels: Option<&Labels>) -> bool {
        if let Some(types) = &self.types {
            if !types.is_empty() && !types.iter().any(|t| t == &event.kind) {
                return false;
            }
        }
        if let Some(ids) = &self.session_ids {
            if !ids.is_empty() {
                match &event.session_id {
                    Some(id) if ids.contains(id) => {}
                    _ => return false,
                }
            }
        }
        if let Some(want) = &self.labels {
            if !want.is_empty() {
                let Some(have) = labels else { return false };
                if !labels_match(have, want) {
                    return false;
                }
            }
        }
        true
    }
}

pub fn labels_match(have: &Labels, want: &Labels) -> bool {
    want.iter().all(|(k, v)| have.get(k) == Some(v))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoreRunnerInfo {
    pub state: String,
    pub server: Option<String>,
    pub device_id: Option<String>,
    pub last_error: Option<String>,
    pub connected_at: Option<String>,
    pub active_runs: u32,
    /// project id → local path; since PLQ-455 the fallback for the project's primary repository
    pub projects: BTreeMap<String, String>,
    /// PLQ-455 (D36): project repository id → local path
    pub repos: BTreeMap<String, String>,
    /// how many runs this device takes at once (`runner.json` `maxConcurrentRuns`, default 2,
    /// 1…64); a further `run.start` is rejected `busy`
    pub max_concurrent_runs: u32,
}

impl CoreRunnerInfo {
    pub fn disabled() -> Self {
        Self {
            state: "disabled".into(),
            server: None,
            device_id: None,
            last_error: None,
            connected_at: None,
            active_runs: 0,
            projects: BTreeMap::new(),
            repos: BTreeMap::new(),
            max_concurrent_runs: crate::runner::DEFAULT_MAX_RUNS,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn agent_event_wire_shape() {
        let e = AgentEvent::ToolResult { id: "t1".into(), output: json!("ok"), is_error: false };
        assert_eq!(serde_json::to_value(&e).unwrap(), json!({"type":"tool_result","id":"t1","output":"ok","isError":false}));
        let e = AgentEvent::TextDelta { text: "a".into() };
        assert_eq!(serde_json::to_value(&e).unwrap(), json!({"type":"text_delta","text":"a"}));
    }

    #[test]
    fn filter_matching() {
        let ev = CoreEvent { seq: 1, ts: "x".into(), session_id: Some("s1".into()), kind: "session.status".into(), data: json!({}) };
        let mut labels = Labels::new();
        labels.insert("hive.source".into(), "server".into());
        let f = EventFilter { labels: Some(labels.clone()), ..Default::default() };
        assert!(f.matches(&ev, Some(&labels)));
        assert!(!f.matches(&ev, None));
        let f = EventFilter { types: Some(vec!["agent.event".into()]), ..Default::default() };
        assert!(!f.matches(&ev, None));
        let f = EventFilter { session_ids: Some(vec!["s2".into()]), ..Default::default() };
        assert!(!f.matches(&ev, None));
    }

    #[test]
    fn start_params_parse() {
        let p: SessionStartParams = serde_json::from_value(json!({
            "kind": "agent", "cwd": "/tmp", "agent": {"permissionMode": "ask_first", "prompt": "hi", "mcpServers": {"hive": {"type":"http","url":"https://x"}}}
        }))
        .unwrap();
        let a = p.agent.unwrap();
        assert_eq!(a.permission_mode, PermissionMode::AskFirst);
        assert_eq!(a.prompt.as_deref(), Some("hi"));
    }
}
