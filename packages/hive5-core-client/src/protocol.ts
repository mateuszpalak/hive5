import type {
  AgentPermissionMode,
  AgentRunEvent,
  ClaudeCliSession,
  ClaudeCliTranscript,
  CoreCgroupKind,
  CoreDaemonInfo,
  CoreRunnerInfo,
  CoreSessionKind,
  CoreSessionLifecycle,
  CoreSessionStatus,
  DeviceHerdrSettings,
  DeviceReviewRequest,
  IsoDate,
  LocalSession,
  ResultFileChange,
  RunGuardSpec,
  TokenUsage,
} from '@hive/contracts';

/**
 * Hive5 Core JSON-RPC protocol (docs/HIVE5-CORE.md §3–§6): the TypeScript mirror of
 * `crates/hive5-core/schema/hive5-core.openrpc.json`. Both must change together. The frames the
 * daemon sends are also described by `crates/hive5-core/schema/hive5-core.schema.json` (generated
 * from the Rust types) and checked at runtime by the zod schemas in `schema.ts` (PLQ-424).
 *
 * Transport: newline-delimited JSON (one JSON-RPC 2.0 message per line, UTF-8) over a unix socket
 * (Windows: named pipe) or the stdio of `hive5-core connect`. No batches. The first request on a
 * connection must be `server.hello`.
 */

export const CORE_PROTOCOL_VERSION = 1;
/** max bytes of one NDJSON line (both directions) */
export const CORE_MAX_LINE_BYTES = 8 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// JSON-RPC envelope
// ---------------------------------------------------------------------------------------------

export type JsonRpcId = number | string;

export interface JsonRpcRequest<P = unknown> {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: P;
}

export interface JsonRpcNotification<P = unknown> {
  jsonrpc: '2.0';
  method: string;
  params?: P;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: CoreErrorData;
}

export type JsonRpcResponse<R = unknown> = { jsonrpc: '2.0'; id: JsonRpcId; result: R } | { jsonrpc: '2.0'; id: JsonRpcId | null; error: JsonRpcErrorObject };

/** Error codes (JSON-RPC standard + Hive5 Core application range -32000…-32099). */
export const CORE_ERROR = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  /** session / approval / subscription does not exist */
  notFound: -32001,
  /** operation not valid in the current state (send to exited session, approve twice …) */
  invalidState: -32002,
  /** server.hello missing or peer not allowed */
  unauthorized: -32003,
  /** limit reached (max sessions, queue full) */
  limit: -32004,
  /** process could not be spawned (claude missing, isolation required but unavailable …) */
  spawnFailed: -32005,
  /** events.subscribe fromSeq is older than the journal keeps; resync with session.list */
  replayGap: -32006,
  /** feature not supported on this platform / build */
  unsupported: -32007,
  timeout: -32008,
  /** cwd outside the configured workspace roots */
  forbiddenPath: -32009,
} as const;
export type CoreErrorCode = (typeof CORE_ERROR)[keyof typeof CORE_ERROR];

/** machine readable reason in `error.data.reason` */
export type { CoreErrorReason } from './error-reasons.ts';

export interface CoreErrorData {
  /** untrusted wire value; read it through `CoreRpcError.reason` (narrowed to `CoreErrorReason`) */
  reason: string;
  /** replay_gap: oldest seq still in the journal */
  oldestSeq?: number;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

export type CoreSessionId = string;

/** Pending ask-first tool permission (agent sessions). */
export interface CoreApproval {
  requestId: string;
  sessionId: CoreSessionId;
  tool: string;
  input: unknown;
  /** Claude's tool_use id when known */
  toolUseId: string | null;
  /** short Polish description for the UI, e.g. "Bash: npm test" */
  title: string;
  detail: string | null;
  createdAt: IsoDate;
}

export interface CoreAgentInfo {
  /** PLQ-427: `codex` for Codex sessions; absent = Claude */
  provider?: 'codex';
  model: string | null;
  permissionMode: AgentPermissionMode;
  /** provider session id (Claude Code session for --resume, Codex thread id); null until reported */
  claudeSessionId: string | null;
  /** completed + running turns */
  turns: number;
  turnInProgress: boolean;
  /** messages queued with mode 'queue' while a turn runs */
  queued: number;
  usage: TokenUsage | null;
  lastResult: string | null;
  lastError: string | null;
}

export interface CoreTerminalInfo {
  command: string[];
  cols: number;
  rows: number;
  title: string | null;
  exitCode: number | null;
  /** connection id of the controlling client (null = nobody in control) */
  controller: string | null;
}

export interface CoreSession {
  id: CoreSessionId;
  kind: CoreSessionKind;
  name: string | null;
  labels: Record<string, string>;
  status: CoreSessionStatus;
  statusReason: string | null;
  lifecycle: CoreSessionLifecycle;
  cwd: string;
  pid: number | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  endedAt: IsoDate | null;
  /** seq of the last event of this session */
  lastSeq: number;
  isolation: CoreIsolationApplied;
  pendingApprovals: CoreApproval[];
  agent: CoreAgentInfo | null;
  terminal: CoreTerminalInfo | null;
}

export interface CoreIsolationApplied {
  uid: number | null;
  /** `seatbelt`: macOS Seatbelt profile (HIVE5-CORE.md §9.10, capability `seatbelt`, PLQ-553) */
  sandbox: 'none' | 'bwrap' | 'seatbelt';
  envKeys: string[];
  /** how the CPU / memory / pids limits are enforced (HIVE5-CORE.md §9.5); `none` = rlimits only; absent before PLQ-552 */
  cgroup?: CoreCgroupKind;
}

/** Isolation requested for a spawn (daemon config decides defaults; see HIVE5-CORE.md §7). */
export interface CoreIsolationOptions {
  /** run as a dedicated uid allocated for this key (e.g. the Hive5 user id); needs a root daemon */
  runAsKey?: string;
  /**
   * 'auto' = bwrap when available, else none. 'seatbelt' = the macOS Seatbelt sandbox (needs the
   * `seatbelt` capability; works where `features` has `seatbelt`); `auto` does not pick it (desktop
   * runner jobs ask for it explicitly, HIVE5-CORE.md §10.6).
   */
  sandbox?: 'none' | 'bwrap' | 'seatbelt' | 'auto';
  /** fail instead of falling back when the requested isolation is not available */
  required?: boolean;
  /** extra read-write paths inside the sandbox (must be under workspace roots or the claude config dir) */
  writablePaths?: string[];
  /**
   * PLQ-554: extra read-only paths inside the sandbox (absolute, existing, not `/`, never a directory
   * that holds the daemon's state dir; may lie outside the workspace roots). No effect without a sandbox.
   */
  readablePaths?: string[];
  /**
   * How the session reaches the network (HIVE5-CORE.md §9.7). `true` / absent = direct (as before),
   * `false` = no network inside bwrap, or a policy object (needs the `egress-proxy` capability).
   */
  network?: boolean | CoreNetworkPolicy;
  /**
   * With cgroup v2 limits (§9.5) `memoryMb` → `memory.max`, `maxProcesses` → `pids.max`, `cpuPercent` → `cpu.max`
   * (percent of one CPU); without them `memoryMb` / `maxProcesses` are rlimits and `cpuPercent` is ignored. 0 = no limit.
   */
  limits?: { memoryMb?: number; maxProcesses?: number; openFiles?: number; cpuPercent?: number };
}

/**
 * `isolation.network` as an object. `proxy` starts a per-session egress proxy and sets the
 * session's `HTTP(S)_PROXY` / `ALL_PROXY`: only allowlisted domains that resolve to public
 * addresses get through. Under bwrap (capability `sandbox-network`, PLQ-551) the session has no
 * host network and reaches the proxy only through a bridge, and under Seatbelt (capability
 * `seatbelt`, PLQ-553) the profile allows only the proxy's loopback port, so the proxy is a
 * boundary; without a sandbox it is enforced for clients that honour the proxy variables only
 * (§9.7, §9.8, §9.10).
 */
export interface CoreNetworkPolicy {
  /** `direct` = as before, `proxy` = through the egress proxy, `none` = no network inside bwrap */
  mode: 'direct' | 'proxy' | 'none';
  /** extra allowed domains: `example.com` (exact) or `*.example.com` (its subdomains, not the apex) */
  allow?: string[];
  /** start from the built-in default allowlist (default true); `false` = only `allow` */
  includeDefaults?: boolean;
  /**
   * `proxy` only, capability `egress-mcp` (PLQ-560): origins `http(s)://host[:port]` of the
   * session's own HTTP MCP servers; each must be the origin of an `http` / `sse` URL in
   * `agent.mcpServers` (at most 8). The session reaches exactly these `host:port` pairs without an
   * allowlist entry, also on loopback, private and CGNAT addresses (Hive5's tools on `127.0.0.1`,
   * a LAN or a tailnet). Under bwrap a loopback origin is bridged into the sandbox; under Seatbelt
   * its port is allowed. A daemon without the capability ignores the field.
   */
  mcpOrigins?: string[];
}

/** MCP servers given to the agent (`--mcp-config`). The daemon adds its own `hive5_core` server. */
export type CoreMcpServer =
  | { type: 'http'; url: string; headers?: Record<string, string> }
  | { type: 'sse'; url: string; headers?: Record<string, string> }
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> };

export interface CoreAttachmentInput {
  name: string;
  mimeType: string;
  /** absolute path on the daemon's machine (already downloaded), or inline base64 */
  path?: string;
  dataBase64?: string;
}

export interface AgentSessionSpec {
  /**
   * PLQ-427: `claude` (default, Claude Code CLI) or `codex` (`codex app-server`, §6.7). Daemons
   * announce Codex support with the `codex` feature in `server.hello`.
   */
  provider?: 'claude' | 'codex';
  /** Codex: CODEX_HOME of the session (server: per Hive5 user); unset = the user's own ~/.codex */
  codexHome?: string;
  /** first user message; omitted = start idle and wait for session.send */
  prompt?: string;
  attachments?: CoreAttachmentInput[];
  systemPrompt?: string;
  /** 'append' (default) = --append-system-prompt, 'replace' = --system-prompt */
  systemPromptMode?: 'append' | 'replace';
  model?: string;
  permissionMode: AgentPermissionMode;
  /** extra tools allowed without asking (Claude Code permission rule syntax) */
  allowedTools?: string[];
  disallowedTools?: string[];
  mcpServers?: Record<string, CoreMcpServer>;
  /** provider session to continue: Claude Code session id (--resume) or Codex thread id (thread/resume) */
  resume?: string;
  maxTurns?: number;
  /** CLAUDE_CONFIG_DIR (per Hive5 user on the server; unset = the CLI's default login) */
  claudeConfigDir?: string;
  /** stop the CLI process after this many idle seconds (it is resumed on the next send); 0 = never */
  idleTimeoutSec?: number;
  /** after a daemon restart interrupted a turn: resume it with this message (default: mark error) */
  recoveryPrompt?: string;
  /**
   * Claude Code setting sources (`--setting-sources`); default `['user']`. A repository's
   * `.claude/settings*.json` (hooks, permission rules, env) only loads with 'project' / 'local'.
   * `[]` = no settings files at all (server runs).
   */
  settingSources?: ('user' | 'project' | 'local')[];
  /** local Claude Code plugin dirs (`--plugin-dir`, e.g. the agent's Hive5 skills); inside the workspace roots */
  pluginDirs?: string[];
  /**
   * v3 (PLAN §15.1 p.4): guard hooks: the daemon writes a settings file whose hooks call
   * `hive5-core hook` and passes it with `--settings` (older daemons ignore it)
   */
  guards?: RunGuardSpec;
}

export interface TerminalSessionSpec {
  /** argv; omitted = the user's shell */
  command?: string[];
  cols?: number;
  rows?: number;
  /** keep scrollback lines in memory (default 5000) */
  scrollback?: number;
}

interface SessionStartCommon {
  name?: string;
  labels?: Record<string, string>;
  cwd: string;
  /** explicit environment additions (validated against the deny list) */
  env?: Record<string, string>;
  isolation?: CoreIsolationOptions;
  /** a second start with the same key returns the existing session (`created: false`) */
  idempotencyKey?: string;
}

export type SessionStartParams = (SessionStartCommon & { kind: 'agent'; agent: AgentSessionSpec }) | (SessionStartCommon & { kind: 'terminal'; terminal?: TerminalSessionSpec });

export interface SessionListParams {
  kind?: CoreSessionKind;
  /** all given labels must match */
  labels?: Record<string, string>;
  status?: CoreSessionStatus[];
  includeExited?: boolean;
}

export type SessionSendMode = 'queue' | 'steer' | 'interrupt';

export interface SessionSendParams {
  sessionId: CoreSessionId;
  text: string;
  /**
   * agent: 'steer' (default) = deliver now, Claude sees it at the next step of the running turn;
   * 'queue' = hold until the running turn ends, then start a new turn;
   * 'interrupt' = interrupt the running turn, then send.
   * terminal: text is typed (mode ignored); `enter` appends a newline.
   */
  mode?: SessionSendMode;
  attachments?: CoreAttachmentInput[];
  enter?: boolean;
}

export interface SessionReadParams {
  sessionId: CoreSessionId;
  /**
   * 'events' (default): persisted events of the session after `fromSeq`
   * 'transcript': user/assistant messages and tool calls as markdown-ish text
   * 'screen': terminal only: current screen (+ `scrollbackLines` of history)
   */
  format?: 'events' | 'transcript' | 'screen';
  fromSeq?: number;
  limit?: number;
  scrollbackLines?: number;
}

export interface CoreScreen {
  cols: number;
  rows: number;
  /** rows of text (trailing spaces trimmed); scrollback first when requested */
  lines: string[];
  cursor: { row: number; col: number; visible: boolean };
  title: string | null;
  /** seq of terminal output included */
  outputSeq: number;
}

export type SessionReadResult = { format: 'events'; events: CoreEvent[]; nextSeq: number; more: boolean } | { format: 'transcript'; text: string } | { format: 'screen'; screen: CoreScreen };

export interface SessionAttachParams {
  sessionId: CoreSessionId;
  /** observe = output only; control = may type (one controller; `force` takes over) */
  mode?: 'observe' | 'control';
  force?: boolean;
}

export interface SessionAttachResult {
  attachmentId: string;
  session: CoreSession;
  /** terminal: snapshot to paint before the live `terminal.output` stream */
  screen: CoreScreen | null;
}

export interface SessionApproveParams {
  sessionId: CoreSessionId;
  requestId: string;
  decision: 'allow' | 'deny';
  /** deny: reason shown to Claude; allow: ignored */
  message?: string;
  /** allow with modified tool input */
  updatedInput?: unknown;
  /** who decided (audit in the session journal) */
  decidedBy?: string;
}

export interface SessionKillParams {
  sessionId: CoreSessionId;
  signal?: 'TERM' | 'KILL';
  /** also delete the session's state directory (transcript) */
  remove?: boolean;
}

export interface TerminalInputParams {
  sessionId: CoreSessionId;
  /** raw input as UTF-8 text or base64 bytes */
  data?: string;
  dataBase64?: string;
  /** named keys: "Enter", "C-c", "Up", "Tab", "Esc", "C-d" … */
  keys?: string[];
}

export interface TerminalResizeParams {
  sessionId: CoreSessionId;
  cols: number;
  rows: number;
}

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

/** Event types carried by `event` notifications and returned by session.read. */
export interface CoreEventMap {
  'session.created': { session: CoreSession };
  'session.updated': { session: CoreSession };
  'session.status': { status: CoreSessionStatus; previous: CoreSessionStatus; reason: string | null; lifecycle: CoreSessionLifecycle };
  'session.exited': { exitCode: number | null; signal: string | null; reason: string | null };
  'session.removed': Record<string, never>;
  /** agent: normalized Claude stream item (no `status` / `done`; see agent.turn.*) */
  'agent.event': { turn: number; event: Exclude<AgentRunEvent, { type: 'status' } | { type: 'done' }> };
  'agent.turn.started': { turn: number; input: string; mode: SessionSendMode | 'start' | 'recovery' };
  'agent.turn.finished': {
    turn: number;
    status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
    result: string | null;
    error: string | null;
    usage: TokenUsage | null;
    claudeSessionId: string | null;
  };
  'agent.claude_session': { claudeSessionId: string };
  'approval.requested': { approval: CoreApproval };
  'approval.resolved': { requestId: string; decision: 'allow' | 'deny' | 'cancelled'; message: string | null; decidedBy: string | null };
  'terminal.title': { title: string | null };
  'terminal.control': { controller: string | null };
  'server.stopping': { reason: string | null };
}

export type CoreEventType = keyof CoreEventMap & string;

export type CoreEvent<K extends CoreEventType = CoreEventType> = {
  [P in K]: {
    /** global, strictly increasing per daemon (persisted across restarts) */
    seq: number;
    ts: IsoDate;
    /** absent for server-level events */
    sessionId?: CoreSessionId;
    type: P;
    data: CoreEventMap[P];
  };
}[K];

export interface EventsSubscribeParams {
  /** replay persisted events with seq > fromSeq first (omit = only new events) */
  fromSeq?: number;
  sessionIds?: CoreSessionId[];
  labels?: Record<string, string>;
  types?: CoreEventType[];
}

export interface EventsSubscribeResult {
  subscriptionId: string;
  /** seq of the newest event at subscribe time (replayed events have seq ≤ headSeq) */
  headSeq: number;
  /** number of replayed events that follow */
  replayed: number;
}

/** Notifications the daemon sends (JSON-RPC requests without id). */
export interface CoreNotificationMap {
  /** event for a subscription */
  event: { subscriptionId: string; event: CoreEvent };
  /** subscription dropped because the client was too slow; resubscribe with fromSeq = lastSeq */
  'events.overflow': { subscriptionId: string; lastSeq: number };
  /** live terminal bytes for an attachment (not persisted in the journal) */
  'terminal.output': { attachmentId: string; sessionId: CoreSessionId; outputSeq: number; dataBase64: string };
  /** an attachment ended (session exited, control taken over, detached by the daemon) */
  'session.detached': { attachmentId: string; sessionId: CoreSessionId; reason: CoreDetachReason };
}

/** why an attachment ended; `lost` = herdr closed the stream or stopped answering (PLQ-470) */
export type CoreDetachReason = 'exited' | 'taken_over' | 'removed' | 'shutdown' | 'slow' | 'lost';

export type CoreNotificationMethod = keyof CoreNotificationMap & string;

// ---------------------------------------------------------------------------------------------
// Server / runner
// ---------------------------------------------------------------------------------------------

export interface ServerHelloParams {
  client: { name: string; version: string };
  protocol: number;
  /** the client's contract revision (informational, PLQ-424) */
  contractRevision?: number;
}

export interface ServerHelloResult {
  protocol: number;
  version: string;
  daemonId: string;
  startedAt: IsoDate;
  features: CoreFeature[];
  /** connection id assigned to this client (terminal controller id) */
  connectionId: string;
  /** PLQ-424: method / frame contract revision (absent = a daemon built before it, revision 0) */
  contractRevision?: number;
  /** PLQ-424: protocol capabilities of the daemon build (`CORE_CAPABILITIES`; unknown ids are kept) */
  capabilities?: string[];
}

export type CoreFeature = 'agent' | 'terminal' | 'approvals' | 'runner' | 'run_as' | 'bwrap' | 'seatbelt' | 'seccomp' | 'cgroup' | 'replay' | 'herdr' | 'codex' | (string & {});

/** `herdr.status` (docs/HIVE5-CORE.md §17) */
/** which herdr speaks on a socket: `core` = herdr core (`hc`, the Herdr app), `legacy` = herdr TUI <= 0.9 */
export type CoreHerdrFlavor = 'core' | 'legacy';

/** handshake result of one herdr socket */
export interface CoreHerdrProbe {
  name: string;
  flavor: CoreHerdrFlavor;
  socket: string;
  ok: boolean;
  /** herdr-core version (hc only) */
  version: string | null;
  error: string | null;
}

export interface CoreHerdrStatus {
  settings: DeviceHerdrSettings;
  /** a herdr server answered */
  available: boolean;
  endpoints: { name: string; socket: string; default: boolean; flavor: CoreHerdrFlavor }[];
  probes: CoreHerdrProbe[];
  /** endpoint name new exports go to */
  exportTarget: string | null;
  /** socket paths looked at when nothing was found */
  searched: string[];
  /** Hive5 sessions shown in herdr */
  exported: number;
  /** herdr sessions found */
  imported: number;
  lastError: string | null;
}

/** `herdr.attach` (§17.8, PLQ-470): a live view of an imported herdr session */
export interface CoreHerdrAttachParams {
  /** an id `herdr.sessions` listed */
  sessionId: string;
  /** `observe` (default) only watches; `control` lets this connection type */
  mode?: 'observe' | 'control';
  cols?: number;
  rows?: number;
  /** `control` without resizing the pane (herdr core keeps its size; D38) */
  keepSize?: boolean;
}

export interface CoreHerdrAttachResult {
  attachmentId: string;
  sessionId: string;
  mode: 'observe' | 'control';
  flavor: CoreHerdrFlavor;
  /** the pane's size when herdr says it (hc) */
  cols: number | null;
  rows: number | null;
  /** `herdr.resize` changes the pane's size (hc `control` only) */
  resizable: boolean;
}

/** `herdr.sessions` */
export interface CoreHerdrSessions {
  available: boolean;
  /**
   * `source: "herdr"`, `workspace` = the herdr session (PLQ-543, §17.9); `herdrSession` repeats it
   * (a daemon older than PLQ-543 sends only `herdrSession`; the zod schema fills `workspace`)
   */
  sessions: LocalSession[];
  error: string | null;
}

export interface RunnerConfigureParams {
  server: string;
  deviceToken: string;
  /** project id → absolute local repository path (merged with existing mapping; null removes) */
  projects?: Record<string, string | null>;
  /** PLQ-455 (D36): project repository id → absolute local path (merged like `projects`; null removes) */
  repos?: Record<string, string | null>;
  /** start the runner connection now (default true) */
  enable?: boolean;
  maxConcurrentRuns?: number;
}

// ---------------------------------------------------------------------------------------------
// Method table
// ---------------------------------------------------------------------------------------------

export interface CoreMethods {
  'server.hello': { params: ServerHelloParams; result: ServerHelloResult };
  'server.status': { params: Record<string, never> | undefined; result: CoreDaemonInfo };
  /** stop the daemon; drain = wait for running agent turns (max `timeoutSec`) */
  'server.stop': { params: { drain?: boolean; timeoutSec?: number } | undefined; result: { stopping: true } };
  'rpc.discover': { params: undefined; result: Record<string, unknown> };

  'session.start': { params: SessionStartParams; result: { session: CoreSession; created: boolean } };
  'session.list': { params: SessionListParams | undefined; result: { sessions: CoreSession[] } };
  'session.get': { params: { sessionId: CoreSessionId }; result: { session: CoreSession } };
  'session.send': { params: SessionSendParams; result: { session: CoreSession; turn: number | null; queued: boolean } };
  'session.interrupt': { params: { sessionId: CoreSessionId; reason?: string }; result: { session: CoreSession } };
  'session.kill': { params: SessionKillParams; result: { session: CoreSession | null } };
  'session.read': { params: SessionReadParams; result: SessionReadResult };
  'session.attach': { params: SessionAttachParams; result: SessionAttachResult };
  'session.detach': { params: { attachmentId: string }; result: { ok: true } };
  'session.approve': { params: SessionApproveParams; result: { session: CoreSession } };
  /** acknowledge `done`/`error` (seen) → idle */
  'session.ack': { params: { sessionId: CoreSessionId }; result: { session: CoreSession } };
  'session.update': { params: { sessionId: CoreSessionId; name?: string | null; labels?: Record<string, string | null> }; result: { session: CoreSession } };

  'terminal.input': { params: TerminalInputParams; result: { ok: true } };
  'terminal.resize': { params: TerminalResizeParams; result: { ok: true } };

  'events.subscribe': { params: EventsSubscribeParams | undefined; result: EventsSubscribeResult };
  'events.unsubscribe': { params: { subscriptionId: string }; result: { ok: true } };

  /**
   * The runner's own `/ws/runner` protocol (jobs, `run.release` and the resume window of PLQ-617,
   * capability `resume-window`; `job.privateConversation` and the retention of private
   * conversations' runs of PLQ-595, capability `private-retention`) is typed in `@hive/contracts`
   * (`runners.ts`), HIVE5-CORE.md §10.
   */
  'runner.status': { params: undefined; result: { runner: CoreRunnerInfo } };
  'runner.configure': { params: RunnerConfigureParams; result: { runner: CoreRunnerInfo } };
  'runner.disable': { params: { forget?: boolean } | undefined; result: { runner: CoreRunnerInfo } };
  /** PLQ-587: send `device.providers` (§10.9) now; `requested` is false without a running runner connection */
  'providers.report': { params: undefined; result: { requested: boolean } };

  /** herdr integration (§17): Hive5 sessions in herdr (export), herdr sessions in Hive5 (import) */
  'herdr.status': { params: undefined; result: { herdr: CoreHerdrStatus } };
  'herdr.sessions': { params: undefined; result: CoreHerdrSessions };
  'herdr.read': { params: { sessionId: string; lines?: number }; result: { text: string } };
  /** live view (PLQ-470): output as `terminal.output`, the end as `session.detached` */
  'herdr.attach': { params: CoreHerdrAttachParams; result: CoreHerdrAttachResult };
  /** keys a person typed (control attachments only; ≤ 16 KiB per call) */
  'herdr.input': { params: { attachmentId: string; data?: string; dataBase64?: string; keys?: string[] }; result: { ok: true } };
  'herdr.resize': { params: { attachmentId: string; cols: number; rows: number }; result: { ok: true } };
  'herdr.detach': { params: { attachmentId: string }; result: { ok: true } };
  'herdr.configure': { params: Partial<DeviceHerdrSettings>; result: { herdr: CoreHerdrStatus } };

  /** Claude Code CLI conversations on the device (§18): read-only list and bounded transcript */
  'claude.sessions': { params: { limit?: number } | undefined; result: { sessions: ClaudeCliSession[] } };
  'claude.read': { params: { sessionId: string }; result: { transcript: ClaudeCliTranscript } };

  /** PLQ-571 (§10.7): one short, tool-less model turn on this device's own provider login */
  'judge.run': { params: CoreJudgeParams; result: CoreJudgeResult };

  /**
   * PLQ-572 (§10.8): a git operation of a result review in a repository inside the workspace roots
   * (snapshot on a hidden ref, bounded diff, the accepted commit, push); which result fields are set
   * depends on `op`
   */
  'review.git': { params: DeviceReviewRequest; result: CoreReviewGitResult };
}

/** `judge.run` params (the `/ws/runner` `judge.start` job carries the same fields, §10.7) */
export interface CoreJudgeParams {
  /** only `claude` (the default) */
  provider?: 'claude';
  /** model id; absent = the CLI's default model */
  model?: string;
  /** replaces the CLI's system prompt (≤ 32 000 characters) */
  system: string;
  /** the one user message (≤ 200 000 characters) */
  prompt: string;
  /** default 45 s, clamped to 1 s … 5 min */
  timeoutMs?: number;
}

export interface CoreJudgeResult {
  /** the answer (≤ 100 000 characters) */
  text: string;
  model: string | null;
  /** the answer was longer and was cut */
  truncated: boolean;
  durationMs: number;
}

/** the answer to `review.git` (`ReviewGitResult` in the schema); fields per `op` (`deviceReviewResultSchemas` in contracts) */
export interface CoreReviewGitResult {
  head?: string;
  tree?: string;
  sha?: string;
  branch?: string;
  exists?: boolean;
  files?: ResultFileChange[];
  patches?: { path: string; patch: string | null }[];
  url?: string;
}

export type CoreMethod = keyof CoreMethods & string;
export type CoreParams<M extends CoreMethod> = CoreMethods[M]['params'];
export type CoreResult<M extends CoreMethod> = CoreMethods[M]['result'];

// ---------------------------------------------------------------------------------------------
// Socket location (HIVE5-CORE.md §2)
// ---------------------------------------------------------------------------------------------

export interface SocketPathEnv {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  username: string;
}

/** Default socket path of the current user's daemon (same rules as the Rust side). */
export function defaultSocketPath(e: SocketPathEnv): string {
  if (e.env['HIVE5_CORE_SOCKET']) return e.env['HIVE5_CORE_SOCKET'];
  if (e.platform === 'win32') return `\\\\.\\pipe\\hive5-core-${e.username}`;
  if (e.platform === 'linux' && e.env['XDG_RUNTIME_DIR'] && !e.env['HIVE5_CORE_STATE_DIR']) return `${e.env['XDG_RUNTIME_DIR']}/hive5-core/hive5-core.sock`;
  return `${defaultStateDir(e)}/run/hive5-core.sock`;
}

/** Default state directory (sessions, journal, config). */
export function defaultStateDir(e: SocketPathEnv): string {
  if (e.env['HIVE5_CORE_STATE_DIR']) return e.env['HIVE5_CORE_STATE_DIR'];
  if (e.platform === 'win32') return `${e.env['LOCALAPPDATA'] ?? `${e.home}\\AppData\\Local`}\\hive5-core`;
  if (e.platform === 'darwin') return `${e.home}/Library/Application Support/hive5-core`;
  return `${e.env['XDG_STATE_HOME'] || `${e.home}/.local/state`}/hive5-core`;
}
