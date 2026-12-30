import type {
  AgentPermissionMode,
  AgentRunEvent,
  ClaudeCliSession,
  ClaudeCliTranscript,
  CoreCgroupKind,
  CoreDaemonInfo,
  EnvironmentReport,
  CoreRepoCloneDone,
  CoreRepoCloneProgress,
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

export const CORE_PROTOCOL_VERSION = 1;
export const CORE_MAX_LINE_BYTES = 8 * 1024 * 1024;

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

export const CORE_ERROR = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  notFound: -32001,
  invalidState: -32002,
  unauthorized: -32003,
  limit: -32004,
  spawnFailed: -32005,
  replayGap: -32006,
  unsupported: -32007,
  timeout: -32008,
  forbiddenPath: -32009,
} as const;
export type CoreErrorCode = (typeof CORE_ERROR)[keyof typeof CORE_ERROR];

export type { CoreErrorReason } from './error-reasons.ts';

export interface CoreErrorData {
  reason: string;
  oldestSeq?: number;
  [key: string]: unknown;
}

export type CoreSessionId = string;

export interface CoreApproval {
  requestId: string;
  sessionId: CoreSessionId;
  tool: string;
  input: unknown;
  toolUseId: string | null;
  title: string;
  detail: string | null;
  createdAt: IsoDate;
}

export interface CoreAgentInfo {
  provider?: 'codex';
  model: string | null;
  permissionMode: AgentPermissionMode;
  claudeSessionId: string | null;
  turns: number;
  turnInProgress: boolean;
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
  lastSeq: number;
  isolation: CoreIsolationApplied;
  pendingApprovals: CoreApproval[];
  agent: CoreAgentInfo | null;
  terminal: CoreTerminalInfo | null;
}

export interface CoreIsolationApplied {
  uid: number | null;
  sandbox: 'none' | 'bwrap' | 'seatbelt';
  envKeys: string[];
  cgroup?: CoreCgroupKind;
}

export interface CoreIsolationOptions {
  runAsKey?: string;
  sandbox?: 'none' | 'bwrap' | 'seatbelt' | 'auto';
  required?: boolean;
  writablePaths?: string[];
  readablePaths?: string[];
  network?: boolean | CoreNetworkPolicy;
  limits?: { memoryMb?: number; maxProcesses?: number; openFiles?: number; cpuPercent?: number };
}

export interface CoreNetworkPolicy {
  mode: 'direct' | 'proxy' | 'none';
  allow?: string[];
  includeDefaults?: boolean;
  mcpOrigins?: string[];
}

export type CoreMcpServer =
  | { type: 'http'; url: string; headers?: Record<string, string> }
  | { type: 'sse'; url: string; headers?: Record<string, string> }
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> };

export interface CoreAttachmentInput {
  name: string;
  mimeType: string;
  path?: string;
  dataBase64?: string;
}

export interface AgentSessionSpec {
  provider?: 'claude' | 'codex';
  codexHome?: string;
  prompt?: string;
  attachments?: CoreAttachmentInput[];
  systemPrompt?: string;
  systemPromptMode?: 'append' | 'replace';
  model?: string;
  permissionMode: AgentPermissionMode;
  allowedTools?: string[];
  disallowedTools?: string[];
  mcpServers?: Record<string, CoreMcpServer>;
  resume?: string;
  maxTurns?: number;
  claudeConfigDir?: string;
  idleTimeoutSec?: number;
  recoveryPrompt?: string;
  settingSources?: ('user' | 'project' | 'local')[];
  pluginDirs?: string[];
  guards?: RunGuardSpec;
}

export interface TerminalSessionSpec {
  command?: string[];
  cols?: number;
  rows?: number;
  scrollback?: number;
}

interface SessionStartCommon {
  name?: string;
  labels?: Record<string, string>;
  cwd: string;
  env?: Record<string, string>;
  isolation?: CoreIsolationOptions;
  idempotencyKey?: string;
}

export type SessionStartParams = (SessionStartCommon & { kind: 'agent'; agent: AgentSessionSpec }) | (SessionStartCommon & { kind: 'terminal'; terminal?: TerminalSessionSpec });

export interface SessionListParams {
  kind?: CoreSessionKind;
  labels?: Record<string, string>;
  status?: CoreSessionStatus[];
  includeExited?: boolean;
}

export type SessionSendMode = 'queue' | 'steer' | 'interrupt';

export interface SessionSendParams {
  sessionId: CoreSessionId;
  text: string;
  mode?: SessionSendMode;
  attachments?: CoreAttachmentInput[];
  enter?: boolean;
}

export interface SessionReadParams {
  sessionId: CoreSessionId;
  format?: 'events' | 'transcript' | 'screen';
  fromSeq?: number;
  limit?: number;
  scrollbackLines?: number;
}

export interface CoreScreen {
  cols: number;
  rows: number;
  lines: string[];
  cursor: { row: number; col: number; visible: boolean };
  title: string | null;
  outputSeq: number;
}

export type SessionReadResult = { format: 'events'; events: CoreEvent[]; nextSeq: number; more: boolean } | { format: 'transcript'; text: string } | { format: 'screen'; screen: CoreScreen };

export interface SessionAttachParams {
  sessionId: CoreSessionId;
  mode?: 'observe' | 'control';
  force?: boolean;
}

export interface SessionAttachResult {
  attachmentId: string;
  session: CoreSession;
  screen: CoreScreen | null;
}

export interface SessionApproveParams {
  sessionId: CoreSessionId;
  requestId: string;
  decision: 'allow' | 'deny';
  message?: string;
  updatedInput?: unknown;
  decidedBy?: string;
}

export interface SessionKillParams {
  sessionId: CoreSessionId;
  signal?: 'TERM' | 'KILL';
  remove?: boolean;
}

export interface TerminalInputParams {
  sessionId: CoreSessionId;
  data?: string;
  dataBase64?: string;
  keys?: string[];
}

export interface TerminalResizeParams {
  sessionId: CoreSessionId;
  cols: number;
  rows: number;
}

export interface CoreEventMap {
  'session.created': { session: CoreSession };
  'session.updated': { session: CoreSession };
  'session.status': { status: CoreSessionStatus; previous: CoreSessionStatus; reason: string | null; lifecycle: CoreSessionLifecycle };
  'session.exited': { exitCode: number | null; signal: string | null; reason: string | null };
  'session.removed': Record<string, never>;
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
  'run.environment': { environment: EnvironmentReport };
  'server.stopping': { reason: string | null };
}

export type CoreEventType = keyof CoreEventMap & string;

export type CoreEvent<K extends CoreEventType = CoreEventType> = {
  [P in K]: {
    seq: number;
    ts: IsoDate;
    sessionId?: CoreSessionId;
    type: P;
    data: CoreEventMap[P];
  };
}[K];

export interface EventsSubscribeParams {
  fromSeq?: number;
  sessionIds?: CoreSessionId[];
  labels?: Record<string, string>;
  types?: CoreEventType[];
}

export interface EventsSubscribeResult {
  subscriptionId: string;
  headSeq: number;
  replayed: number;
}

export interface CoreNotificationMap {
  event: { subscriptionId: string; event: CoreEvent };
  'events.overflow': { subscriptionId: string; lastSeq: number };
  'terminal.output': { attachmentId: string; sessionId: CoreSessionId; outputSeq: number; dataBase64: string };
  'session.detached': { attachmentId: string; sessionId: CoreSessionId; reason: CoreDetachReason };
  'repo.clone.progress': CoreRepoCloneProgress;
  'repo.clone.done': CoreRepoCloneDone;
}

export interface CoreRepoCloneParams {
  repoId: string;
  url: string;
  branch?: string;
  dir: string;
}

export type CoreDetachReason = 'exited' | 'taken_over' | 'removed' | 'shutdown' | 'slow' | 'lost';

export type CoreNotificationMethod = keyof CoreNotificationMap & string;

export interface ServerHelloParams {
  client: { name: string; version: string };
  protocol: number;
  contractRevision?: number;
}

export interface ServerHelloResult {
  protocol: number;
  version: string;
  daemonId: string;
  startedAt: IsoDate;
  features: CoreFeature[];
  connectionId: string;
  contractRevision?: number;
  capabilities?: string[];
}

export type CoreFeature = 'agent' | 'terminal' | 'approvals' | 'runner' | 'run_as' | 'bwrap' | 'seatbelt' | 'seccomp' | 'cgroup' | 'replay' | 'herdr' | 'codex' | (string & {});

export type CoreHerdrFlavor = 'core' | 'legacy';

export interface CoreHerdrProbe {
  name: string;
  flavor: CoreHerdrFlavor;
  socket: string;
  ok: boolean;
  version: string | null;
  error: string | null;
}

export interface CoreHerdrStatus {
  settings: DeviceHerdrSettings;
  available: boolean;
  endpoints: { name: string; socket: string; default: boolean; flavor: CoreHerdrFlavor }[];
  probes: CoreHerdrProbe[];
  exportTarget: string | null;
  searched: string[];
  exported: number;
  imported: number;
  lastError: string | null;
}

export interface CoreHerdrAttachParams {
  sessionId: string;
  mode?: 'observe' | 'control';
  cols?: number;
  rows?: number;
  keepSize?: boolean;
}

export interface CoreHerdrAttachResult {
  attachmentId: string;
  sessionId: string;
  mode: 'observe' | 'control';
  flavor: CoreHerdrFlavor;
  cols: number | null;
  rows: number | null;
  resizable: boolean;
}

export interface CoreHerdrSessions {
  available: boolean;
  sessions: LocalSession[];
  error: string | null;
}

export interface RunnerConfigureParams {
  server: string;
  deviceToken: string;
  projects?: Record<string, string | null>;
  repos?: Record<string, string | null>;
  enable?: boolean;
  maxConcurrentRuns?: number;
}

export interface CoreMethods {
  'server.hello': { params: ServerHelloParams; result: ServerHelloResult };
  'server.status': { params: Record<string, never> | undefined; result: CoreDaemonInfo };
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
  'session.ack': { params: { sessionId: CoreSessionId }; result: { session: CoreSession } };
  'session.update': { params: { sessionId: CoreSessionId; name?: string | null; labels?: Record<string, string | null> }; result: { session: CoreSession } };

  'terminal.input': { params: TerminalInputParams; result: { ok: true } };
  'terminal.resize': { params: TerminalResizeParams; result: { ok: true } };

  'events.subscribe': { params: EventsSubscribeParams | undefined; result: EventsSubscribeResult };
  'events.unsubscribe': { params: { subscriptionId: string }; result: { ok: true } };

  'runner.status': { params: undefined; result: { runner: CoreRunnerInfo } };
  'runner.configure': { params: RunnerConfigureParams; result: { runner: CoreRunnerInfo } };
  'runner.disable': { params: { forget?: boolean } | undefined; result: { runner: CoreRunnerInfo } };
  'providers.report': { params: undefined; result: { requested: boolean } };
  'providers.limits': { params: undefined; result: { requested: boolean } };

  'herdr.status': { params: undefined; result: { herdr: CoreHerdrStatus } };
  'herdr.sessions': { params: undefined; result: CoreHerdrSessions };
  'herdr.read': { params: { sessionId: string; lines?: number }; result: { text: string } };
  'herdr.attach': { params: CoreHerdrAttachParams; result: CoreHerdrAttachResult };
  'herdr.input': { params: { attachmentId: string; data?: string; dataBase64?: string; keys?: string[] }; result: { ok: true } };
  'herdr.resize': { params: { attachmentId: string; cols: number; rows: number }; result: { ok: true } };
  'herdr.detach': { params: { attachmentId: string }; result: { ok: true } };
  'herdr.configure': { params: Partial<DeviceHerdrSettings>; result: { herdr: CoreHerdrStatus } };

  'claude.sessions': { params: { limit?: number } | undefined; result: { sessions: ClaudeCliSession[] } };
  'claude.read': { params: { sessionId: string }; result: { transcript: ClaudeCliTranscript } };

  'judge.run': { params: CoreJudgeParams; result: CoreJudgeResult };

  'review.git': { params: DeviceReviewRequest; result: CoreReviewGitResult };

  'repo.clone': { params: CoreRepoCloneParams; result: { cloneId: string; dir: string } };
  'repo.clone.cancel': { params: { cloneId: string }; result: { cancelled: boolean } };
}

export interface CoreJudgeParams {
  provider?: 'claude';
  model?: string;
  system: string;
  prompt: string;
  timeoutMs?: number;
}

export interface CoreJudgeResult {
  text: string;
  model: string | null;
  truncated: boolean;
  durationMs: number;
}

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

export interface SocketPathEnv {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  username: string;
}

export function defaultSocketPath(e: SocketPathEnv): string {
  if (e.env['HIVE5_CORE_SOCKET']) return e.env['HIVE5_CORE_SOCKET'];
  if (e.platform === 'win32') return `\\\\.\\pipe\\hive5-core-${e.username}`;
  if (e.platform === 'linux' && e.env['XDG_RUNTIME_DIR'] && !e.env['HIVE5_CORE_STATE_DIR']) return `${e.env['XDG_RUNTIME_DIR']}/hive5-core/hive5-core.sock`;
  return `${defaultStateDir(e)}/run/hive5-core.sock`;
}

export function defaultStateDir(e: SocketPathEnv): string {
  if (e.env['HIVE5_CORE_STATE_DIR']) return e.env['HIVE5_CORE_STATE_DIR'];
  if (e.platform === 'win32') return `${e.env['LOCALAPPDATA'] ?? `${e.home}\\AppData\\Local`}\\hive5-core`;
  if (e.platform === 'darwin') return `${e.home}/Library/Application Support/hive5-core`;
  return `${e.env['XDG_STATE_HOME'] || `${e.home}/.local/state`}/hive5-core`;
}
