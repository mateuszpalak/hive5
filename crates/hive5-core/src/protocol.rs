//! Typed wire frames of the Hive5 Core protocol and their JSON Schema (PLQ-424).
//!
//! `types.rs` holds the domain types (sessions, screens, request params); this module adds what a
//! client receives on the wire: the `server.hello` result, every method result, the notifications,
//! the typed journal events and the JSON-RPC envelopes. All of them derive `schemars::JsonSchema`;
//! [`json_schema`] assembles them into `schema/hive5-core.schema.json` (printed by
//! `hive5-core schema --json-schema`, checked by `committed_json_schema_is_current`). The TS client
//! (`packages/hive5-core-client/src/schema.ts`) validates every incoming frame with zod schemas that
//! are tested against this file and against [`sample_frames`].
//!
//! The daemon still builds most frames with `json!`; `tests/protocol.rs` proves that the frames a
//! real daemon sends deserialize into these types and serialize back unchanged ([`conform_frame`]).

use std::collections::BTreeMap;

use schemars::generate::SchemaSettings;
use schemars::{JsonSchema, Schema, SchemaGenerator};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::error::ErrorReason;
use crate::herdr::{HerdrStatus, ImportSnapshot};
pub use crate::session::DetachReason;
use crate::types::*;

/// Revision of the method / frame contract. Bumped only for an **incompatible** change (a field is
/// removed or changes meaning, a method goes away); additive changes keep it and add a capability.
/// Clients compare it on every `server.hello` (`packages/contracts/src/core-contract.ts`).
pub const CONTRACT_REVISION: u32 = 1;

/// Stable ids of protocol capabilities this build understands. Never rename one: clients of other
/// versions compare the strings. Unlike `features` (what is usable on this machine: bwrap, seatbelt, run_as),
/// capabilities depend only on the build.
pub const CAPABILITIES: &[&str] = &[
    // frames are described by schema/hive5-core.schema.json (PLQ-424)
    "json-schema",
    // session.update (rename, labels)
    "session-update",
    // AgentSessionSpec.guards (guard hooks, PLAN §15.1 p.4)
    "agent-guards",
    // AgentSessionSpec.settingSources / pluginDirs
    "setting-sources",
    "plugin-dirs",
    // herdr.* methods (§17), herdr core and the legacy herdr TUI
    "herdr",
    // herdr.attach / input / resize / detach: live view and typing (§17.8, PLQ-470)
    "herdr-live",
    // claude.sessions / claude.read (§18, PLQ-436)
    "claude-sessions",
    // isolation.network as an object: mode direct / proxy / none and the egress allowlist (§9.7, PLQ-550)
    "egress-proxy",
    // isolation.limits.cpuPercent, cgroup v2 limits per session, isolation.cgroup (§9.5, PLQ-552)
    "cgroup-limits",
    // bwrap sessions in network mode proxy / none have no host network (proxy through the egress
    // bridge), a seccomp filter (`features`: seccomp) and a narrowed /etc (§9.8, PLQ-551)
    "sandbox-network",
    // isolation.sandbox: seatbelt (macOS Seatbelt profile per session, network only through the
    // egress proxy in proxy mode; `features`: seatbelt where sandbox-exec works) (§9.10, PLQ-553)
    "seatbelt",
    // isolation.network.mcpOrigins: the session's own MCP servers reachable in proxy mode, also on
    // loopback / LAN / tailnet addresses (bridged into bwrap, allowed by Seatbelt) (§9.7, PLQ-560)
    "egress-mcp",
    // judge.run and the runner's judge.start: one short tool-less model turn (§10.7, PLQ-571)
    "judge",
    // review.git: result review snapshots, bounded diffs and the accepted commit in a repository
    // on this device (§10.8, PLQ-572)
    "review-git",
    // the runner's provider.login.*: the owner signs the device in to Claude from Hive5; only the
    // sign-in URL and the pasted code pass the server, the credentials stay here (§10.10, PLQ-589)
    "provider-login",
    // the runner's resume window: a parallel run's worktree stays after the run for a same-session
    // continuation (`job.resumeWindowMs`, `job.continuesRunId`, `run.release`) (§10.3, PLQ-617)
    "resume-window",
    // the runner's retention of private conversations: a DM / group DM run's session, scratch
    // folder and worktree are removed when its resume window ends (`job.privateConversation`,
    // feature `private_retention`) (§10.3, PLQ-595, D11)
    "private-retention",
];

/// The Hive5 server REST/WS contract revision this build was written against
/// (`API_CONTRACT_REVISION` in `packages/contracts/src/server-contract.ts`). The runner logs a
/// warning when the server announces another one; it never refuses to connect because of it.
pub const SERVER_CONTRACT_REVISION: u32 = 1;

/// What the Hive5 server announced in its `/ws/runner` hello (PLQ-421 fields).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerContract {
    /// the revision this build expects
    Same { capabilities: Vec<String> },
    /// another revision: the runner keeps working (the runner protocol is negotiated separately)
    Different { server: u64, capabilities: Vec<String> },
    /// no `contractRevision` (a server built before PLQ-421) or an unreadable value
    Unknown,
}

/// Read `contractRevision` / `capabilities` from the server's runner hello. Never fails: a
/// malformed value counts as unknown, unknown capability ids are kept as strings.
pub fn server_contract(hello: &Value) -> ServerContract {
    let Some(rev) = hello.get("contractRevision").and_then(Value::as_u64) else { return ServerContract::Unknown };
    let capabilities: Vec<String> = hello
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).take(200).map(|c| c.chars().take(64).collect()).collect())
        .unwrap_or_default();
    if rev == u64::from(SERVER_CONTRACT_REVISION) {
        ServerContract::Same { capabilities }
    } else {
        ServerContract::Different { server: rev, capabilities }
    }
}

// ---------------------------------------------------------------------------------------------
// Handshake
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct HelloClient {
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct HelloParams {
    pub client: HelloClient,
    pub protocol: u32,
    /// the client's contract revision (informational; the client decides compatibility)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contract_revision: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct HelloResult {
    pub protocol: u32,
    pub version: String,
    pub daemon_id: String,
    pub started_at: String,
    /// usable on this machine (agent, terminal, approvals, replay, runner, herdr, codex, run_as, bwrap, seatbelt, seccomp, cgroup)
    pub features: Vec<String>,
    /// connection id assigned to this client (terminal controller id)
    pub connection_id: String,
    /// [`CONTRACT_REVISION`]
    pub contract_revision: u32,
    /// [`CAPABILITIES`]
    pub capabilities: Vec<String>,
}

// ---------------------------------------------------------------------------------------------
// Journal events
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionSnapshotData {
    pub session: CoreSession,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionStatusData {
    pub status: SessionStatus,
    pub previous: SessionStatus,
    pub reason: Option<String>,
    pub lifecycle: Lifecycle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionExitedData {
    pub exit_code: Option<i64>,
    pub signal: Option<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct EmptyData {}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AgentEventData {
    pub turn: u32,
    pub event: AgentEvent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TurnMode {
    Queue,
    Steer,
    Interrupt,
    Start,
    Recovery,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AgentTurnStartedData {
    pub turn: u32,
    pub input: String,
    pub mode: TurnMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TurnStatus {
    Succeeded,
    Failed,
    Cancelled,
    Interrupted,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AgentTurnFinishedData {
    pub turn: u32,
    pub status: TurnStatus,
    pub result: Option<String>,
    pub error: Option<String>,
    pub usage: Option<TokenUsage>,
    pub claude_session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AgentClaudeSessionData {
    pub claude_session_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ApprovalRequestedData {
    pub approval: CoreApproval,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalOutcome {
    Allow,
    Deny,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalResolvedData {
    pub request_id: String,
    pub decision: ApprovalOutcome,
    pub message: Option<String>,
    pub decided_by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TerminalTitleData {
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TerminalControlData {
    pub controller: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ServerStoppingData {
    pub reason: Option<String>,
}

/// `type` + `data` of a journal event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "type", content = "data")]
pub enum EventBody {
    #[serde(rename = "session.created")]
    SessionCreated(SessionSnapshotData),
    #[serde(rename = "session.updated")]
    SessionUpdated(SessionSnapshotData),
    #[serde(rename = "session.status")]
    SessionStatus(SessionStatusData),
    #[serde(rename = "session.exited")]
    SessionExited(SessionExitedData),
    #[serde(rename = "session.removed")]
    SessionRemoved(EmptyData),
    #[serde(rename = "agent.event")]
    AgentEvent(AgentEventData),
    #[serde(rename = "agent.turn.started")]
    AgentTurnStarted(AgentTurnStartedData),
    #[serde(rename = "agent.turn.finished")]
    AgentTurnFinished(AgentTurnFinishedData),
    #[serde(rename = "agent.claude_session")]
    AgentClaudeSession(AgentClaudeSessionData),
    #[serde(rename = "approval.requested")]
    ApprovalRequested(ApprovalRequestedData),
    #[serde(rename = "approval.resolved")]
    ApprovalResolved(ApprovalResolvedData),
    #[serde(rename = "terminal.title")]
    TerminalTitle(TerminalTitleData),
    #[serde(rename = "terminal.control")]
    TerminalControl(TerminalControlData),
    #[serde(rename = "server.stopping")]
    ServerStopping(ServerStoppingData),
}

/// A journal event with a typed body (the schema of [`CoreEvent`]).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TypedEvent {
    pub seq: u64,
    pub ts: String,
    /// absent for server-level events
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(flatten)]
    pub body: EventBody,
}

impl JsonSchema for CoreEvent {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "CoreEvent".into()
    }

    fn json_schema(generator: &mut SchemaGenerator) -> Schema {
        TypedEvent::json_schema(generator)
    }
}

// ---------------------------------------------------------------------------------------------
// Notifications (daemon → client)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EventNotification {
    pub subscription_id: String,
    pub event: CoreEvent,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EventsOverflowNotification {
    pub subscription_id: String,
    pub last_seq: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutputNotification {
    pub attachment_id: String,
    pub session_id: String,
    pub output_seq: u64,
    pub data_base64: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetachedNotification {
    pub attachment_id: String,
    pub session_id: String,
    pub reason: DetachReason,
}

/// `method` + `params` of a notification. Clients ignore methods they do not know.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "method", content = "params")]
pub enum Notification {
    #[serde(rename = "event")]
    Event(EventNotification),
    #[serde(rename = "events.overflow")]
    EventsOverflow(EventsOverflowNotification),
    #[serde(rename = "terminal.output")]
    TerminalOutput(TerminalOutputNotification),
    #[serde(rename = "session.detached")]
    SessionDetached(SessionDetachedNotification),
}

// ---------------------------------------------------------------------------------------------
// Method results
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionsCounts {
    pub total: u64,
    pub working: u64,
    pub blocked: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SandboxKind {
    None,
    Bwrap,
    Seatbelt,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IsolationInfo {
    pub run_as: bool,
    pub sandbox: SandboxKind,
    /// cgroup v2 limits per session (§9.5)
    pub cgroup: crate::types::CgroupKind,
    /// why cgroup limits are unavailable on Linux (absent when they work, off or not Linux)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cgroup_reason: Option<String>,
}

/// `server.status` (`CoreDaemonInfo` in contracts)
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DaemonInfo {
    pub version: String,
    pub protocol: u32,
    pub pid: u32,
    pub started_at: String,
    pub state_dir: String,
    pub socket: String,
    pub sessions: SessionsCounts,
    /// null while the runner is disabled
    pub runner: Option<CoreRunnerInfo>,
    pub isolation: IsolationInfo,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct StoppingResult {
    pub stopping: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct OkResult {
    pub ok: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionResult {
    pub session: CoreSession,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionStartResult {
    pub session: CoreSession,
    pub created: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionListResult {
    pub sessions: Vec<CoreSession>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionSendResult {
    pub session: CoreSession,
    pub turn: Option<u32>,
    pub queued: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionKillResult {
    pub session: Option<CoreSession>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "format", rename_all = "snake_case")]
pub enum SessionReadResult {
    #[serde(rename_all = "camelCase")]
    Events {
        events: Vec<CoreEvent>,
        next_seq: u64,
        more: bool,
    },
    Transcript {
        text: String,
    },
    Screen {
        screen: CoreScreen,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionAttachResult {
    pub attachment_id: String,
    pub session: CoreSession,
    pub screen: Option<CoreScreen>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EventsSubscribeResult {
    pub subscription_id: String,
    pub head_seq: u64,
    pub replayed: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RunnerResult {
    pub runner: CoreRunnerInfo,
}

/// `providers.report` (PLQ-587): whether a runner connection was asked to report now
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ProvidersReportResult {
    pub requested: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct HerdrResult {
    pub herdr: HerdrStatus,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TextResult {
    pub text: String,
}

/// `claude.sessions` (§18)
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ClaudeSessionsResult {
    pub sessions: Vec<crate::claude_history::ClaudeCliSession>,
}

/// `claude.read` (§18)
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ClaudeReadResult {
    pub transcript: crate::claude_history::ClaudeCliTranscript,
}

// ---------------------------------------------------------------------------------------------
// Errors and envelopes
// ---------------------------------------------------------------------------------------------

/// `error.data`: a machine readable `reason` plus reason-specific fields (`oldestSeq`, `supported` …).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ErrorData {
    pub reason: ErrorReason,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ErrorObject {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<ErrorData>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum JsonRpcVersion {
    #[serde(rename = "2.0")]
    V2,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum RequestId {
    Number(i64),
    String(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ResultFrame {
    pub jsonrpc: JsonRpcVersion,
    pub id: RequestId,
    /// shape per method: `x-results` in the schema document
    pub result: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ErrorFrame {
    pub jsonrpc: JsonRpcVersion,
    /// null when the request could not be read (parse error, line too long)
    pub id: Option<RequestId>,
    pub error: ErrorObject,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct NotificationFrame {
    pub jsonrpc: JsonRpcVersion,
    #[serde(flatten)]
    pub notification: Notification,
}

/// Everything the daemon writes on a connection (one per NDJSON line).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum ServerFrame {
    Notification(NotificationFrame),
    Error(ErrorFrame),
    Result(ResultFrame),
}

// ---------------------------------------------------------------------------------------------
// Schema document
// ---------------------------------------------------------------------------------------------

fn results(g: &mut SchemaGenerator) -> Map<String, Value> {
    let any_object = json!({"type": "object"});
    let mut m = Map::new();
    let mut put = |name: &str, schema: Value| {
        m.insert(name.to_string(), schema);
    };
    put("server.hello", g.subschema_for::<HelloResult>().to_value());
    put("server.status", g.subschema_for::<DaemonInfo>().to_value());
    put("server.stop", g.subschema_for::<StoppingResult>().to_value());
    put("rpc.discover", any_object);
    put("session.start", g.subschema_for::<SessionStartResult>().to_value());
    put("session.list", g.subschema_for::<SessionListResult>().to_value());
    let session = g.subschema_for::<SessionResult>().to_value();
    for method in ["session.get", "session.interrupt", "session.approve", "session.ack", "session.update"] {
        put(method, session.clone());
    }
    put("session.send", g.subschema_for::<SessionSendResult>().to_value());
    put("session.kill", g.subschema_for::<SessionKillResult>().to_value());
    put("session.read", g.subschema_for::<SessionReadResult>().to_value());
    put("session.attach", g.subschema_for::<SessionAttachResult>().to_value());
    let ok = g.subschema_for::<OkResult>().to_value();
    for method in ["session.detach", "terminal.input", "terminal.resize", "events.unsubscribe", "herdr.input", "herdr.resize", "herdr.detach"] {
        put(method, ok.clone());
    }
    put("events.subscribe", g.subschema_for::<EventsSubscribeResult>().to_value());
    let runner = g.subschema_for::<RunnerResult>().to_value();
    for method in ["runner.status", "runner.configure", "runner.disable"] {
        put(method, runner.clone());
    }
    put("providers.report", g.subschema_for::<ProvidersReportResult>().to_value());
    let herdr = g.subschema_for::<HerdrResult>().to_value();
    put("herdr.status", herdr.clone());
    put("herdr.configure", herdr);
    put("herdr.sessions", g.subschema_for::<ImportSnapshot>().to_value());
    put("herdr.read", g.subschema_for::<TextResult>().to_value());
    put("herdr.attach", g.subschema_for::<crate::herdr_live::LiveAttach>().to_value());
    put("claude.sessions", g.subschema_for::<ClaudeSessionsResult>().to_value());
    put("claude.read", g.subschema_for::<ClaudeReadResult>().to_value());
    put("judge.run", g.subschema_for::<crate::judge::JudgeResult>().to_value());
    put("review.git", g.subschema_for::<crate::review_git::ReviewGitResult>().to_value());
    m
}

fn notifications(g: &mut SchemaGenerator) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("event".into(), g.subschema_for::<EventNotification>().to_value());
    m.insert("events.overflow".into(), g.subschema_for::<EventsOverflowNotification>().to_value());
    m.insert("terminal.output".into(), g.subschema_for::<TerminalOutputNotification>().to_value());
    m.insert("session.detached".into(), g.subschema_for::<SessionDetachedNotification>().to_value());
    m
}

fn events(g: &mut SchemaGenerator) -> Map<String, Value> {
    let mut m = Map::new();
    let snapshot = g.subschema_for::<SessionSnapshotData>().to_value();
    m.insert("session.created".into(), snapshot.clone());
    m.insert("session.updated".into(), snapshot);
    m.insert("session.status".into(), g.subschema_for::<SessionStatusData>().to_value());
    m.insert("session.exited".into(), g.subschema_for::<SessionExitedData>().to_value());
    m.insert("session.removed".into(), g.subschema_for::<EmptyData>().to_value());
    m.insert("agent.event".into(), g.subschema_for::<AgentEventData>().to_value());
    m.insert("agent.turn.started".into(), g.subschema_for::<AgentTurnStartedData>().to_value());
    m.insert("agent.turn.finished".into(), g.subschema_for::<AgentTurnFinishedData>().to_value());
    m.insert("agent.claude_session".into(), g.subschema_for::<AgentClaudeSessionData>().to_value());
    m.insert("approval.requested".into(), g.subschema_for::<ApprovalRequestedData>().to_value());
    m.insert("approval.resolved".into(), g.subschema_for::<ApprovalResolvedData>().to_value());
    m.insert("terminal.title".into(), g.subschema_for::<TerminalTitleData>().to_value());
    m.insert("terminal.control".into(), g.subschema_for::<TerminalControlData>().to_value());
    m.insert("server.stopping".into(), g.subschema_for::<ServerStoppingData>().to_value());
    m
}

/// Request params, generated with deserialize semantics (optional fields may be omitted) into
/// their own definitions (`x-requests.$defs`).
fn requests() -> Value {
    let mut g = SchemaSettings::draft2020_12()
        .for_deserialize()
        .with(|s| {
            s.definitions_path = "/x-requests/$defs/".into();
        })
        .into_generator();
    let mut m = Map::new();
    m.insert("server.hello".into(), g.subschema_for::<HelloParams>().to_value());
    m.insert("session.start".into(), g.subschema_for::<SessionStartParams>().to_value());
    m.insert("session.send".into(), g.subschema_for::<SessionSendParams>().to_value());
    m.insert("session.read".into(), g.subschema_for::<crate::daemon::ReadParams>().to_value());
    m.insert("session.approve".into(), g.subschema_for::<crate::daemon::ApproveParams>().to_value());
    m.insert("events.subscribe".into(), g.subschema_for::<EventFilter>().to_value());
    m.insert("runner.configure".into(), g.subschema_for::<crate::runner::ConfigureParams>().to_value());
    m.insert("judge.run".into(), g.subschema_for::<crate::judge::JudgeParams>().to_value());
    let defs = g.take_definitions(true);
    json!({"methods": m, "$defs": defs})
}

/// The JSON Schema (2020-12) of every frame the daemon sends, as committed in
/// `schema/hive5-core.schema.json`. The root validates one NDJSON line (daemon → client).
pub fn json_schema() -> Value {
    let mut g = SchemaSettings::draft2020_12().for_serialize().into_generator();
    let root = g.subschema_for::<ServerFrame>().to_value();
    let results = results(&mut g);
    let notifications = notifications(&mut g);
    let events = events(&mut g);
    let defs = g.take_definitions(true);
    let mut doc = json!({
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "Hive5 Core protocol",
        "description": "Frames the hive5-core daemon sends (one JSON-RPC 2.0 message per NDJSON line, docs/HIVE5-CORE.md). Generated from crates/hive5-core/src/protocol.rs; run `HIVE5_CORE_UPDATE_SCHEMA=1 cargo test committed_json_schema_is_current` after changing it. x-results: result schema per method; x-notifications: params per notification method; x-events: data per event type; x-requests: params of the typed requests.",
        "x-protocol": PROTOCOL_VERSION,
        "x-contractRevision": CONTRACT_REVISION,
        "x-capabilities": CAPABILITIES,
        "x-results": results,
        "x-notifications": notifications,
        "x-events": events,
        "x-requests": requests(),
        "$defs": defs,
    });
    if let (Some(obj), Some(root)) = (doc.as_object_mut(), root.as_object()) {
        for (k, v) in root {
            obj.insert(k.clone(), v.clone());
        }
    }
    doc
}

/// Pretty JSON as committed in `schema/hive5-core.schema.json`.
#[expect(clippy::expect_used, reason = "a serde_json::Value always serializes")]
pub fn json_schema_pretty() -> String {
    let mut s = serde_json::to_string_pretty(&json_schema()).expect("serializable");
    s.push('\n');
    s
}

// ---------------------------------------------------------------------------------------------
// Conformance helpers (tests, `tests/protocol.rs`)
// ---------------------------------------------------------------------------------------------

/// Numbers compare by value (`3` and `3.0` are the same on the wire for JS).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same(a, b)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn round_trip<T: Serialize + for<'de> Deserialize<'de>>(what: &str, v: &Value) -> Result<(), String> {
    let typed: T = serde_json::from_value(v.clone()).map_err(|e| format!("{what}: {e} in {v}"))?;
    let back = serde_json::to_value(&typed).map_err(|e| format!("{what}: {e}"))?;
    if same(&back, v) {
        Ok(())
    } else {
        Err(format!("{what}: fields lost or added\n  sent: {v}\n typed: {back}"))
    }
}

/// Does a method result match its typed schema exactly (nothing missing, nothing extra)?
pub fn conform_result(method: &str, result: &Value) -> Result<(), String> {
    match method {
        "server.hello" => round_trip::<HelloResult>(method, result),
        "server.status" => round_trip::<DaemonInfo>(method, result),
        "server.stop" => round_trip::<StoppingResult>(method, result),
        "rpc.discover" => result.is_object().then_some(()).ok_or_else(|| "rpc.discover: not an object".into()),
        "session.start" => round_trip::<SessionStartResult>(method, result),
        "session.list" => round_trip::<SessionListResult>(method, result),
        "session.get" | "session.interrupt" | "session.approve" | "session.ack" | "session.update" => round_trip::<SessionResult>(method, result),
        "session.send" => round_trip::<SessionSendResult>(method, result),
        "session.kill" => round_trip::<SessionKillResult>(method, result),
        "session.read" => round_trip::<SessionReadResult>(method, result),
        "session.attach" => round_trip::<SessionAttachResult>(method, result),
        "session.detach" | "terminal.input" | "terminal.resize" | "events.unsubscribe" | "herdr.input" | "herdr.resize" | "herdr.detach" => {
            round_trip::<OkResult>(method, result)
        }
        "events.subscribe" => round_trip::<EventsSubscribeResult>(method, result),
        "runner.status" | "runner.configure" | "runner.disable" => round_trip::<RunnerResult>(method, result),
        "providers.report" => round_trip::<ProvidersReportResult>(method, result),
        "herdr.status" | "herdr.configure" => round_trip::<HerdrResult>(method, result),
        "herdr.sessions" => round_trip::<ImportSnapshot>(method, result),
        "herdr.read" => round_trip::<TextResult>(method, result),
        "herdr.attach" => round_trip::<crate::herdr_live::LiveAttach>(method, result),
        other => Err(format!("no result schema for {other}")),
    }
}

/// Does a frame match [`ServerFrame`] (with a typed body for notifications and events)?
pub fn conform_frame(frame: &Value) -> Result<(), String> {
    round_trip::<ServerFrame>("frame", frame)?;
    if frame.get("method").is_some() {
        round_trip::<NotificationFrame>("notification", frame)?;
        if frame["method"] == "event" {
            round_trip::<TypedEvent>("event", &frame["params"]["event"])?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Sample frames (schema/hive5-core.samples.json, read by the TS conformance test)
// ---------------------------------------------------------------------------------------------

fn sample_session(kind: SessionKind) -> CoreSession {
    let mut labels = Labels::new();
    labels.insert("hive.source".into(), "server".into());
    let agent = (kind == SessionKind::Agent).then(|| CoreAgentInfo {
        provider: None,
        model: Some("claude-sonnet-4-5".into()),
        permission_mode: PermissionMode::AskFirst,
        claude_session_id: Some("c0ffee".into()),
        turns: 1,
        turn_in_progress: true,
        queued: 0,
        usage: Some(TokenUsage { input_tokens: 12.0, output_tokens: 34.0, cache_read_tokens: Some(5.0), cache_write_tokens: None, cost_usd: Some(0.01) }),
        last_result: None,
        last_error: None,
    });
    let terminal = (kind == SessionKind::Terminal).then(|| CoreTerminalInfo {
        command: vec!["/bin/sh".into()],
        cols: 80,
        rows: 24,
        title: None,
        exit_code: None,
        controller: Some("c_1".into()),
    });
    CoreSession {
        id: if kind == SessionKind::Agent { "s_agent".into() } else { "s_term".into() },
        kind,
        name: Some("Review".into()),
        labels,
        status: SessionStatus::Blocked,
        status_reason: None,
        lifecycle: Lifecycle::Running,
        cwd: "/home/ala/repo".into(),
        pid: Some(4242),
        created_at: "2026-11-29T10:00:00.000Z".into(),
        updated_at: "2026-11-29T10:00:05.000Z".into(),
        ended_at: None,
        last_seq: 7,
        isolation: CoreIsolationApplied {
            uid: None,
            sandbox: "none".into(),
            env_keys: vec!["HOME".into(), "PATH".into()],
            cgroup: crate::types::CgroupKind::SystemdScope,
        },
        pending_approvals: if kind == SessionKind::Agent {
            vec![CoreApproval {
                request_id: "r_1".into(),
                session_id: "s_agent".into(),
                tool: "Bash".into(),
                input: json!({"command": "npm test"}),
                tool_use_id: Some("toolu_1".into()),
                title: "Bash: npm test".into(),
                detail: None,
                created_at: "2026-11-29T10:00:04.000Z".into(),
            }]
        } else {
            vec![]
        },
        agent,
        terminal,
    }
}

fn sample_event(seq: u64, session: Option<&str>, body: EventBody) -> Value {
    to(&TypedEvent { seq, ts: "2026-11-29T10:00:01.000Z".into(), session_id: session.map(str::to_string), body })
}

fn result_frame(id: i64, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

fn notification(method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "method": method, "params": params})
}

/// Deterministic frames built from the typed Rust values, one per frame / method / event kind.
/// Every entry is `{name, method?, frame}`; `method` names the request a result frame answers.
pub fn sample_frames() -> Vec<Value> {
    let agent = sample_session(SessionKind::Agent);
    let term = sample_session(SessionKind::Terminal);
    let screen = CoreScreen {
        cols: 80,
        rows: 2,
        lines: vec!["$ echo hive-42".into(), "hive-42".into()],
        cursor: CoreScreenCursor { row: 1, col: 7, visible: true },
        title: None,
        output_seq: 3,
    };
    let hello = HelloResult {
        protocol: PROTOCOL_VERSION,
        version: "0.2.0".into(),
        daemon_id: "d_sample".into(),
        started_at: "2026-11-29T09:59:00.000Z".into(),
        features: vec!["agent".into(), "terminal".into(), "approvals".into(), "replay".into(), "runner".into(), "herdr".into()],
        connection_id: "c_1".into(),
        contract_revision: CONTRACT_REVISION,
        capabilities: CAPABILITIES.iter().map(|c| c.to_string()).collect(),
    };
    let runner = CoreRunnerInfo {
        state: "online".into(),
        server: Some("https://hive.example".into()),
        device_id: Some("dev_1".into()),
        last_error: None,
        connected_at: Some("2026-11-29T09:59:30.000Z".into()),
        active_runs: 1,
        projects: BTreeMap::from([("p_1".to_string(), "/home/ala/repo".to_string())]),
        repos: BTreeMap::from([("r_1".to_string(), "/home/ala/payments".to_string())]),
        max_concurrent_runs: 2,
    };
    let daemon = DaemonInfo {
        version: "0.2.0".into(),
        protocol: PROTOCOL_VERSION,
        pid: 4100,
        started_at: "2026-11-29T09:59:00.000Z".into(),
        state_dir: "/home/ala/.local/state/hive5-core".into(),
        socket: "/run/user/1000/hive5-core/hive5-core.sock".into(),
        sessions: SessionsCounts { total: 2, working: 0, blocked: 1 },
        runner: Some(runner.clone()),
        isolation: IsolationInfo { run_as: false, sandbox: SandboxKind::None, cgroup: crate::types::CgroupKind::SystemdScope, cgroup_reason: None },
    };
    let events = [
        sample_event(1, Some("s_agent"), EventBody::SessionCreated(SessionSnapshotData { session: agent.clone() })),
        sample_event(2, Some("s_agent"), EventBody::SessionUpdated(SessionSnapshotData { session: agent.clone() })),
        sample_event(
            3,
            Some("s_agent"),
            EventBody::SessionStatus(SessionStatusData {
                status: SessionStatus::Working,
                previous: SessionStatus::Idle,
                reason: None,
                lifecycle: Lifecycle::Running,
            }),
        ),
        sample_event(4, Some("s_agent"), EventBody::AgentTurnStarted(AgentTurnStartedData { turn: 1, input: "Hi".into(), mode: TurnMode::Start })),
        sample_event(5, Some("s_agent"), EventBody::AgentEvent(AgentEventData { turn: 1, event: AgentEvent::TextDelta { text: "Hej".into() } })),
        sample_event(
            6,
            Some("s_agent"),
            EventBody::AgentEvent(AgentEventData {
                turn: 1,
                event: AgentEvent::ToolUse { id: "toolu_1".into(), name: "Bash".into(), input: json!({"command": "ls"}) },
            }),
        ),
        sample_event(
            7,
            Some("s_agent"),
            EventBody::AgentEvent(AgentEventData { turn: 1, event: AgentEvent::ToolResult { id: "toolu_1".into(), output: json!("a.txt"), is_error: false } }),
        ),
        sample_event(
            8,
            Some("s_agent"),
            EventBody::AgentEvent(AgentEventData {
                turn: 1,
                event: AgentEvent::ApprovalRequest { request_id: "r_1".into(), title: "Bash: npm test".into(), detail: Some("npm test".into()) },
            }),
        ),
        sample_event(
            9,
            Some("s_agent"),
            EventBody::AgentEvent(AgentEventData {
                turn: 1,
                event: AgentEvent::Usage {
                    usage: TokenUsage { input_tokens: 1.0, output_tokens: 2.0, cache_read_tokens: None, cache_write_tokens: None, cost_usd: None },
                },
            }),
        ),
        sample_event(
            10,
            Some("s_agent"),
            EventBody::AgentEvent(AgentEventData {
                turn: 1,
                event: AgentEvent::RateLimit {
                    limits: ProviderLimits {
                        provider: "claude".into(),
                        windows: vec![ProviderLimitWindow { id: "five_hour".into(), label: "5 hours".into(), used_percent: Some(42.0), resets_at: None }],
                        fetched_at: "2026-11-29T10:00:00.000Z".into(),
                        stale: false,
                    },
                },
            }),
        ),
        sample_event(11, Some("s_agent"), EventBody::AgentEvent(AgentEventData { turn: 1, event: AgentEvent::Error { message: "boom".into() } })),
        sample_event(12, Some("s_agent"), EventBody::ApprovalRequested(ApprovalRequestedData { approval: agent.pending_approvals[0].clone() })),
        sample_event(
            13,
            Some("s_agent"),
            EventBody::ApprovalResolved(ApprovalResolvedData {
                request_id: "r_1".into(),
                decision: ApprovalOutcome::Allow,
                message: None,
                decided_by: Some("u_ala".into()),
            }),
        ),
        sample_event(
            14,
            Some("s_agent"),
            EventBody::AgentTurnFinished(AgentTurnFinishedData {
                turn: 1,
                status: TurnStatus::Succeeded,
                result: Some("Gotowe".into()),
                error: None,
                usage: None,
                claude_session_id: Some("c0ffee".into()),
            }),
        ),
        sample_event(15, Some("s_agent"), EventBody::AgentClaudeSession(AgentClaudeSessionData { claude_session_id: "c0ffee".into() })),
        sample_event(16, Some("s_term"), EventBody::TerminalTitle(TerminalTitleData { title: Some("vim".into()) })),
        sample_event(17, Some("s_term"), EventBody::TerminalControl(TerminalControlData { controller: None })),
        sample_event(18, Some("s_term"), EventBody::SessionExited(SessionExitedData { exit_code: Some(0), signal: None, reason: None })),
        sample_event(19, Some("s_term"), EventBody::SessionRemoved(EmptyData {})),
        sample_event(20, None, EventBody::ServerStopping(ServerStoppingData { reason: Some("stop".into()) })),
    ];
    let mut out = vec![json!({"name": "result server.hello", "method": "server.hello", "frame": result_frame(1, to(&hello))})];
    let results: Vec<(&str, Value)> = vec![
        ("server.status", to(&daemon)),
        ("server.stop", to(&StoppingResult { stopping: true })),
        ("session.start", to(&SessionStartResult { session: agent.clone(), created: true })),
        ("session.list", to(&SessionListResult { sessions: vec![agent.clone(), term.clone()] })),
        ("session.get", to(&SessionResult { session: term.clone() })),
        ("session.send", to(&SessionSendResult { session: agent.clone(), turn: Some(2), queued: false })),
        ("session.kill", to(&SessionKillResult { session: None })),
        (
            "session.read",
            to(&SessionReadResult::Events { events: serde_json::from_value(Value::Array(events[..3].to_vec())).unwrap_or_default(), next_seq: 3, more: false }),
        ),
        ("session.read", to(&SessionReadResult::Transcript { text: "## User\n\nHi".into() })),
        ("session.read", to(&SessionReadResult::Screen { screen: screen.clone() })),
        ("session.attach", to(&SessionAttachResult { attachment_id: "a_1".into(), session: term.clone(), screen: Some(screen) })),
        ("session.detach", to(&OkResult { ok: true })),
        ("events.subscribe", to(&EventsSubscribeResult { subscription_id: "sub_1".into(), head_seq: 20, replayed: 0 })),
        ("runner.status", to(&RunnerResult { runner })),
        ("herdr.read", to(&TextResult { text: "hello\nworld".into() })),
        (
            "herdr.attach",
            to(&crate::herdr_live::LiveAttach {
                attachment_id: "ha_1".into(),
                session_id: "herdr:hc:t7".into(),
                mode: crate::herdr_live::LiveMode::Control,
                flavor: crate::herdr::Flavor::Core,
                cols: Some(120),
                rows: Some(32),
                resizable: true,
            }),
        ),
        ("herdr.input", to(&OkResult { ok: true })),
    ];
    for (i, (method, result)) in results.into_iter().enumerate() {
        out.push(json!({"name": format!("result {method}"), "method": method, "frame": result_frame(i as i64 + 2, result)}));
    }
    out.push(json!({"name": "result with a string id", "method": "session.detach", "frame": {"jsonrpc": "2.0", "id": "x-1", "result": {"ok": true}}}));
    let errors = [
        crate::error::RpcError::replay_gap(42),
        crate::error::RpcError::unauthorized(ErrorReason::ProtocolMismatch, "Unsupported protocol version 9").with("supported", json!([PROTOCOL_VERSION])),
        crate::error::RpcError::session_not_found("s_x"),
    ];
    for (i, e) in errors.iter().enumerate() {
        out.push(json!({"name": format!("error {}", e.reason.as_str()), "frame": {"jsonrpc": "2.0", "id": i as i64 + 100, "error": e.to_json()}}));
    }
    out.push(json!({"name": "error without id", "frame": {"jsonrpc": "2.0", "id": null, "error": crate::error::RpcError::parse_error().to_json()}}));
    for e in events {
        let name = format!("event {}", e["type"].as_str().unwrap_or("?"));
        out.push(json!({"name": name, "frame": notification("event", json!({"subscriptionId": "sub_1", "event": e}))}));
    }
    out.push(json!({"name": "notification events.overflow", "frame": notification("events.overflow", to(&EventsOverflowNotification { subscription_id: "sub_1".into(), last_seq: 20 }))}));
    out.push(json!({"name": "notification terminal.output", "frame": notification("terminal.output", to(&TerminalOutputNotification { attachment_id: "a_1".into(), session_id: "s_term".into(), output_seq: 4, data_base64: "aGl2ZS00Mg0K".into() }))}));
    out.push(json!({"name": "notification session.detached", "frame": notification("session.detached", to(&SessionDetachedNotification { attachment_id: "a_1".into(), session_id: "s_term".into(), reason: DetachReason::TakenOver }))}));
    out.push(json!({"name": "notification session.detached (herdr)", "frame": notification("session.detached", to(&SessionDetachedNotification { attachment_id: "ha_1".into(), session_id: "herdr:hc:t7".into(), reason: DetachReason::Lost }))}));
    out
}

fn to<T: Serialize>(v: &T) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}

/// Pretty JSON as committed in `schema/hive5-core.samples.json`.
#[expect(clippy::expect_used, reason = "a serde_json::Value always serializes")]
pub fn samples_pretty() -> String {
    let mut s = serde_json::to_string_pretty(&json!({
        "description": "Sample daemon → client frames built from the typed Rust values (crates/hive5-core/src/protocol.rs). Validated by packages/hive5-core-client/src/schema.test.ts against hive5-core.schema.json and the zod schemas.",
        "samples": sample_frames(),
    }))
    .expect("serializable");
    s.push('\n');
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_committed(file: &str, current: String) {
        let path = format!("{}/schema/{file}", env!("CARGO_MANIFEST_DIR"));
        if std::env::var("HIVE5_CORE_UPDATE_SCHEMA").is_ok() {
            std::fs::write(&path, &current).unwrap();
        }
        let committed = std::fs::read_to_string(&path).unwrap_or_default();
        assert!(
            committed == current,
            "schema/{file} is stale: run HIVE5_CORE_UPDATE_SCHEMA=1 cargo test --manifest-path crates/hive5-core/Cargo.toml protocol::"
        );
    }

    #[test]
    fn committed_json_schema_is_current() {
        check_committed("hive5-core.schema.json", json_schema_pretty());
    }

    #[test]
    fn committed_samples_are_current() {
        check_committed("hive5-core.samples.json", samples_pretty());
    }

    #[test]
    fn samples_conform_to_the_typed_frames() {
        for s in sample_frames() {
            let frame = &s["frame"];
            conform_frame(frame).unwrap_or_else(|e| panic!("{}: {e}", s["name"]));
            if let Some(method) = s["method"].as_str() {
                conform_result(method, &frame["result"]).unwrap_or_else(|e| panic!("{}: {e}", s["name"]));
            }
        }
    }

    #[test]
    fn every_method_has_a_result_schema_and_refs_resolve() {
        let doc = json_schema();
        let results = doc["x-results"].as_object().unwrap();
        let names: Vec<&str> = results.keys().map(String::as_str).collect();
        let mut want = crate::rpc::methods::METHODS.to_vec();
        want.sort_unstable();
        let mut have = names.clone();
        have.sort_unstable();
        assert_eq!(have, want);
        let text = doc.to_string();
        for cap in text.split("\"$ref\":\"#/").skip(1) {
            let path = &cap[..cap.find('"').unwrap()];
            let mut node = &doc;
            for part in path.split('/') {
                node = node.get(part).unwrap_or_else(|| panic!("unresolved $ref #/{path}"));
            }
        }
        let events = doc["x-events"].as_object().unwrap();
        assert_eq!(events.len(), 14);
    }

    #[test]
    fn hello_result_round_trips_with_contract_fields() {
        let v = &sample_frames()[0]["frame"]["result"];
        assert_eq!(v["contractRevision"], CONTRACT_REVISION);
        assert!(v["capabilities"].as_array().unwrap().iter().any(|c| c == "json-schema"));
    }

    #[test]
    fn reads_the_server_contract_from_the_runner_hello() {
        assert_eq!(server_contract(&json!({"t": "hello", "protocol": 2})), ServerContract::Unknown);
        assert_eq!(server_contract(&json!({"t": "hello", "contractRevision": "x"})), ServerContract::Unknown);
        assert_eq!(
            server_contract(&json!({"t": "hello", "contractRevision": SERVER_CONTRACT_REVISION, "capabilities": ["herdr", 3, "dm-tabs"]})),
            ServerContract::Same { capabilities: vec!["herdr".into(), "dm-tabs".into()] }
        );
        assert_eq!(server_contract(&json!({"t": "hello", "contractRevision": 7})), ServerContract::Different { server: 7, capabilities: vec![] });
    }

    #[test]
    fn extra_or_missing_fields_are_caught() {
        let mut f = sample_frames()[0]["frame"].clone();
        f["result"]["surprise"] = json!(1);
        assert!(conform_result("server.hello", &f["result"]).is_err());
        let mut f = sample_frames()[0]["frame"].clone();
        f["result"].as_object_mut().unwrap().remove("daemonId");
        assert!(conform_result("server.hello", &f["result"]).is_err());
    }
}
