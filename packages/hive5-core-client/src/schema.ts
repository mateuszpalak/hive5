import { z } from 'zod';
import {
  claudeCliSessionSchema,
  claudeCliTranscriptSchema,
  EXTERNAL_WORKSPACE_SOURCES,
  type AgentRunEvent,
  type CoreDaemonInfo,
  type CoreRunnerInfo,
  type LocalSession,
  type ProviderLimits,
  type TokenUsage,
} from '@hive/contracts';
import type {
  CoreAgentInfo,
  CoreApproval,
  CoreEvent,
  CoreEventMap,
  CoreEventType,
  CoreHerdrSessions,
  CoreHerdrStatus,
  CoreIsolationApplied,
  CoreMethod,
  CoreNotificationMap,
  CoreNotificationMethod,
  CoreResult,
  CoreScreen,
  CoreSession,
  CoreTerminalInfo,
  JsonRpcErrorObject,
  JsonRpcId,
  ServerHelloResult,
} from './protocol.ts';

/**
 * PLQ-424: zod schemas of every frame the daemon sends. The source of truth is the Rust side
 * (`crates/hive5-core/src/protocol.rs` → `crates/hive5-core/schema/hive5-core.schema.json`);
 * `schema.test.ts` checks these schemas against that file and against the sample frames it ships.
 *
 * Objects are loose (unknown keys pass through) so an additive change on the daemon side never
 * breaks an older client; unknown notification methods, event types and agent event types are
 * reported as `unknown` and ignored by the client.
 */

const str = z.string();
const nullableStr = z.string().nullable();
const count = z.number().int().nonnegative();
const labels = z.record(z.string(), z.string());

export const tokenUsageSchema = z.looseObject({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number().optional(),
  cacheWriteTokens: z.number().optional(),
  costUsd: z.number().optional(),
}) satisfies z.ZodType<TokenUsage>;

const providerLimitsSchema = z.looseObject({
  provider: str,
  windows: z.array(z.looseObject({ id: str, label: str, usedPercent: z.number().nullable(), resetsAt: nullableStr })),
  fetchedAt: str,
  stale: z.boolean(),
}) satisfies z.ZodType<ProviderLimits>;

const sessionStatusSchema = z.enum(['working', 'blocked', 'done', 'idle', 'error']);
const lifecycleSchema = z.enum(['starting', 'running', 'suspended', 'exited']);

export const coreApprovalSchema = z.looseObject({
  requestId: str,
  sessionId: str,
  tool: str,
  input: z.unknown(),
  toolUseId: nullableStr,
  title: str,
  detail: nullableStr,
  createdAt: str,
}) satisfies z.ZodType<CoreApproval>;

const agentInfoSchema = z.looseObject({
  // PLQ-427: Codex sessions (absent = Claude)
  provider: z.literal('codex').optional(),
  model: nullableStr,
  permissionMode: z.enum(['read_only', 'ask_first', 'full']),
  claudeSessionId: nullableStr,
  turns: count,
  turnInProgress: z.boolean(),
  queued: count,
  usage: tokenUsageSchema.nullable(),
  lastResult: nullableStr,
  lastError: nullableStr,
}) satisfies z.ZodType<CoreAgentInfo>;

const terminalInfoSchema = z.looseObject({
  command: z.array(str),
  cols: count,
  rows: count,
  title: nullableStr,
  exitCode: z.number().int().nullable(),
  controller: nullableStr,
}) satisfies z.ZodType<CoreTerminalInfo>;

const cgroupKindSchema = z.enum(['none', 'delegated', 'systemd_scope']);

const isolationSchema = z.looseObject({
  uid: count.nullable(),
  sandbox: z.enum(['none', 'bwrap', 'seatbelt']),
  envKeys: z.array(str),
  cgroup: cgroupKindSchema.optional(),
}) satisfies z.ZodType<CoreIsolationApplied>;

export const coreSessionSchema = z.looseObject({
  id: str,
  kind: z.enum(['agent', 'terminal']),
  name: nullableStr,
  labels,
  status: sessionStatusSchema,
  statusReason: nullableStr,
  lifecycle: lifecycleSchema,
  cwd: str,
  pid: count.nullable(),
  createdAt: str,
  updatedAt: str,
  endedAt: nullableStr,
  lastSeq: count,
  isolation: isolationSchema,
  pendingApprovals: z.array(coreApprovalSchema),
  agent: agentInfoSchema.nullable(),
  terminal: terminalInfoSchema.nullable(),
}) satisfies z.ZodType<CoreSession>;

export const coreScreenSchema = z.looseObject({
  cols: count,
  rows: count,
  lines: z.array(str),
  cursor: z.looseObject({ row: count, col: count, visible: z.boolean() }),
  title: nullableStr,
  outputSeq: count,
}) satisfies z.ZodType<CoreScreen>;

// ---- agent events ---------------------------------------------------------------------------------

type CoreAgentEvent = CoreEventMap['agent.event']['event'];

const AGENT_EVENT_SCHEMAS = {
  text_delta: z.looseObject({ type: z.literal('text_delta'), text: str }),
  message: z.looseObject({ type: z.literal('message'), text: str }),
  thinking: z.looseObject({ type: z.literal('thinking'), text: str }),
  tool_use: z.looseObject({ type: z.literal('tool_use'), id: str, name: str, input: z.unknown() }),
  tool_result: z.looseObject({ type: z.literal('tool_result'), id: str, output: z.unknown(), isError: z.boolean() }),
  approval_request: z.looseObject({ type: z.literal('approval_request'), requestId: str, title: str, detail: str.optional() }),
  approval_auto: z.looseObject({ type: z.literal('approval_auto'), requestId: str, title: str, ruleId: str, rule: str }),
  usage: z.looseObject({ type: z.literal('usage'), usage: tokenUsageSchema }),
  rate_limit: z.looseObject({ type: z.literal('rate_limit'), limits: providerLimitsSchema }),
  user_message: z.looseObject({ type: z.literal('user_message'), text: str, mode: z.literal('steer'), authorId: str.optional(), authorName: str.optional() }),
  error: z.looseObject({ type: z.literal('error'), message: str }),
  guard: z.looseObject({ type: z.literal('guard'), guard: z.enum(['todo_continuation', 'reply_guard', 'compact_reinject']), message: str, count: z.number().optional() }),
} as const satisfies { [K in CoreAgentEvent['type']]: z.ZodType<Extract<AgentRunEvent, { type: K }>> };

type AgentEventType = keyof typeof AGENT_EVENT_SCHEMAS;
const isAgentEventType = (t: unknown): t is AgentEventType => typeof t === 'string' && Object.hasOwn(AGENT_EVENT_SCHEMAS, t);

export const agentEventSchema = z.discriminatedUnion('type', [
  AGENT_EVENT_SCHEMAS.text_delta,
  AGENT_EVENT_SCHEMAS.message,
  AGENT_EVENT_SCHEMAS.thinking,
  AGENT_EVENT_SCHEMAS.tool_use,
  AGENT_EVENT_SCHEMAS.tool_result,
  AGENT_EVENT_SCHEMAS.approval_request,
  AGENT_EVENT_SCHEMAS.approval_auto,
  AGENT_EVENT_SCHEMAS.usage,
  AGENT_EVENT_SCHEMAS.rate_limit,
  AGENT_EVENT_SCHEMAS.user_message,
  AGENT_EVENT_SCHEMAS.error,
  AGENT_EVENT_SCHEMAS.guard,
]) satisfies z.ZodType<CoreAgentEvent>;

// ---- journal events -------------------------------------------------------------------------------

const sessionSnapshotSchema = z.looseObject({ session: coreSessionSchema });
const nullableReason = z.looseObject({ reason: nullableStr });

export const CORE_EVENT_DATA_SCHEMAS = {
  'session.created': sessionSnapshotSchema,
  'session.updated': sessionSnapshotSchema,
  'session.status': z.looseObject({ status: sessionStatusSchema, previous: sessionStatusSchema, reason: nullableStr, lifecycle: lifecycleSchema }),
  'session.exited': z.looseObject({ exitCode: z.number().int().nullable(), signal: nullableStr, reason: nullableStr }),
  'session.removed': z.object({}),
  'agent.event': z.looseObject({ turn: count, event: agentEventSchema }),
  'agent.turn.started': z.looseObject({ turn: count, input: str, mode: z.enum(['queue', 'steer', 'interrupt', 'start', 'recovery']) }),
  'agent.turn.finished': z.looseObject({
    turn: count,
    status: z.enum(['succeeded', 'failed', 'cancelled', 'interrupted']),
    result: nullableStr,
    error: nullableStr,
    usage: tokenUsageSchema.nullable(),
    claudeSessionId: nullableStr,
  }),
  'agent.claude_session': z.looseObject({ claudeSessionId: str }),
  'approval.requested': z.looseObject({ approval: coreApprovalSchema }),
  'approval.resolved': z.looseObject({ requestId: str, decision: z.enum(['allow', 'deny', 'cancelled']), message: nullableStr, decidedBy: nullableStr }),
  'terminal.title': z.looseObject({ title: nullableStr }),
  'terminal.control': z.looseObject({ controller: nullableStr }),
  'server.stopping': nullableReason,
} as const satisfies { [K in CoreEventType]: z.ZodType<CoreEventMap[K]> };

const isEventType = (t: unknown): t is CoreEventType => typeof t === 'string' && Object.hasOwn(CORE_EVENT_DATA_SCHEMAS, t);

export const coreEventEnvelopeSchema = z.looseObject({ seq: count, ts: str, sessionId: str.optional(), type: str, data: z.unknown() });

/** Problems are one short sentence plus the paths zod reported (never the frame contents). */
function summarize(error: z.ZodError): string {
  const parts = error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  const more = error.issues.length > 3 ? ` (+${error.issues.length - 3})` : '';
  return parts.join('; ') + more;
}

export type Parsed<T> = { status: 'ok'; value: T } | { status: 'unknown'; kind: string } | { status: 'invalid'; issues: string };

export function parseCoreEvent(value: unknown): Parsed<CoreEvent> {
  const env = coreEventEnvelopeSchema.safeParse(value);
  if (!env.success) return { status: 'invalid', issues: summarize(env.error) };
  const { type, data } = env.data;
  if (!isEventType(type)) return { status: 'unknown', kind: type };
  if (type === 'agent.event' && data && typeof data === 'object' && 'event' in data) {
    const inner: unknown = data.event;
    const innerType = inner && typeof inner === 'object' && 'type' in inner ? inner.type : undefined;
    if (typeof innerType === 'string' && !isAgentEventType(innerType)) return { status: 'unknown', kind: `agent.event:${innerType}` };
  }
  const parsed = CORE_EVENT_DATA_SCHEMAS[type].safeParse(data);
  if (!parsed.success) return { status: 'invalid', issues: `${type}: ${summarize(parsed.error)}` };
  const event = { ...env.data, type, data: parsed.data } as CoreEvent;
  return { status: 'ok', value: event };
}

// ---- notifications --------------------------------------------------------------------------------

export const CORE_NOTIFICATION_SCHEMAS = {
  event: z.looseObject({ subscriptionId: str, event: z.looseObject({}) }),
  'events.overflow': z.looseObject({ subscriptionId: str, lastSeq: count }),
  'terminal.output': z.looseObject({ attachmentId: str, sessionId: str, outputSeq: count, dataBase64: str }),
  'session.detached': z.looseObject({ attachmentId: str, sessionId: str, reason: z.enum(['exited', 'taken_over', 'removed', 'shutdown', 'slow', 'lost']) }),
} as const satisfies { [K in CoreNotificationMethod]: z.ZodType<Omit<CoreNotificationMap[K], 'event'>> };

export type ParsedNotification = { [K in CoreNotificationMethod]: { method: K; params: CoreNotificationMap[K] } }[CoreNotificationMethod] | { method: 'unknown'; name: string };

const isNotificationMethod = (m: string): m is CoreNotificationMethod => Object.hasOwn(CORE_NOTIFICATION_SCHEMAS, m);

export function parseCoreNotification(method: string, params: unknown): Parsed<ParsedNotification> {
  if (!isNotificationMethod(method)) return { status: 'ok', value: { method: 'unknown', name: method } };
  if (method === 'event') {
    const p = CORE_NOTIFICATION_SCHEMAS.event.safeParse(params);
    if (!p.success) return { status: 'invalid', issues: `event: ${summarize(p.error)}` };
    const event = parseCoreEvent(p.data.event);
    if (event.status !== 'ok') return event;
    return { status: 'ok', value: { method, params: { subscriptionId: p.data.subscriptionId, event: event.value } } };
  }
  const p = CORE_NOTIFICATION_SCHEMAS[method].safeParse(params);
  if (!p.success) return { status: 'invalid', issues: `${method}: ${summarize(p.error)}` };
  return { status: 'ok', value: { method, params: p.data } as ParsedNotification };
}

// ---- method results -------------------------------------------------------------------------------

export const serverHelloResultSchema = z.looseObject({
  protocol: z.number().int(),
  version: str,
  daemonId: str,
  startedAt: str,
  features: z.array(str),
  connectionId: str,
  contractRevision: count.optional(),
  capabilities: z.array(str.max(64)).max(200).optional(),
}) satisfies z.ZodType<ServerHelloResult>;

const runnerInfoSchema = z.looseObject({
  state: z.enum(['disabled', 'connecting', 'online', 'offline', 'unauthorized', 'revoked']),
  server: nullableStr,
  deviceId: nullableStr,
  lastError: nullableStr,
  connectedAt: nullableStr,
  activeRuns: count,
  projects: z.record(z.string(), z.string()),
  /** PLQ-455: absent on a daemon before it */
  repos: z.record(z.string(), z.string()).optional(),
}) satisfies z.ZodType<CoreRunnerInfo>;

const daemonInfoSchema = z.looseObject({
  version: str,
  protocol: z.number().int(),
  pid: count,
  startedAt: str,
  stateDir: str,
  socket: str,
  sessions: z.looseObject({ total: count, working: count, blocked: count }),
  runner: runnerInfoSchema.nullable(),
  isolation: z.looseObject({ runAs: z.boolean(), sandbox: z.enum(['none', 'bwrap', 'seatbelt']), cgroup: cgroupKindSchema.optional(), cgroupReason: str.optional() }),
}) satisfies z.ZodType<CoreDaemonInfo>;

const flavorSchema = z.enum(['core', 'legacy']);
/** a daemon older than PLQ-543 sends only `herdrSession`; the result always has `workspace` */
const localSessionSchema = z
  .looseObject({
    id: str,
    source: z.enum(EXTERNAL_WORKSPACE_SOURCES),
    workspace: str.optional(),
    herdrSession: str.optional(),
    paneId: str,
    workspaceId: str,
    tabId: str,
    agent: nullableStr,
    title: nullableStr,
    status: z.enum(['idle', 'working', 'blocked', 'done', 'unknown']),
    cwd: nullableStr,
    focused: z.boolean(),
  })
  .refine((s) => (s.workspace ?? s.herdrSession) !== undefined, { message: 'workspace is required', path: ['workspace'] })
  .transform((s): LocalSession => ({ ...s, workspace: s.workspace ?? s.herdrSession ?? '' })) satisfies z.ZodType<LocalSession>;

const herdrStatusSchema = z.looseObject({
  settings: z.looseObject({ export: z.boolean(), import: z.boolean() }),
  available: z.boolean(),
  endpoints: z.array(z.looseObject({ name: str, socket: str, default: z.boolean(), flavor: flavorSchema })),
  probes: z.array(z.looseObject({ name: str, flavor: flavorSchema, socket: str, ok: z.boolean(), version: nullableStr, error: nullableStr })),
  exportTarget: nullableStr,
  searched: z.array(str),
  exported: count,
  imported: count,
  lastError: nullableStr,
}) satisfies z.ZodType<CoreHerdrStatus>;

const herdrSessionsSchema = z.looseObject({ available: z.boolean(), sessions: z.array(localSessionSchema), error: nullableStr }) satisfies z.ZodType<CoreHerdrSessions>;

const rawEvent = coreEventEnvelopeSchema;
const sessionResult = z.looseObject({ session: coreSessionSchema });
const okResult = z.looseObject({ ok: z.literal(true) });
const runnerResult = z.looseObject({ runner: runnerInfoSchema });
const herdrResult = z.looseObject({ herdr: herdrStatusSchema });

/**
 * Result schema per method. `session.read` events are checked as envelopes here (their bodies the
 * same way as live events, by the caller of `parseCoreEvent`), so one event of an unknown type does
 * not fail the whole page.
 */
export const CORE_RESULT_SCHEMAS = {
  'server.hello': serverHelloResultSchema,
  'server.status': daemonInfoSchema,
  'server.stop': z.looseObject({ stopping: z.literal(true) }),
  'rpc.discover': z.record(z.string(), z.unknown()),
  'session.start': z.looseObject({ session: coreSessionSchema, created: z.boolean() }),
  'session.list': z.looseObject({ sessions: z.array(coreSessionSchema) }),
  'session.get': sessionResult,
  'session.send': z.looseObject({ session: coreSessionSchema, turn: count.nullable(), queued: z.boolean() }),
  'session.interrupt': sessionResult,
  'session.kill': z.looseObject({ session: coreSessionSchema.nullable() }),
  'session.read': z.discriminatedUnion('format', [
    z.looseObject({ format: z.literal('events'), events: z.array(rawEvent), nextSeq: count, more: z.boolean() }),
    z.looseObject({ format: z.literal('transcript'), text: str }),
    z.looseObject({ format: z.literal('screen'), screen: coreScreenSchema }),
  ]),
  'session.attach': z.looseObject({ attachmentId: str, session: coreSessionSchema, screen: coreScreenSchema.nullable() }),
  'session.detach': okResult,
  'session.approve': sessionResult,
  'session.ack': sessionResult,
  'session.update': sessionResult,
  'terminal.input': okResult,
  'terminal.resize': okResult,
  'events.subscribe': z.looseObject({ subscriptionId: str, headSeq: count, replayed: count }),
  'events.unsubscribe': okResult,
  'runner.status': runnerResult,
  'runner.configure': runnerResult,
  'runner.disable': runnerResult,
  'providers.report': z.looseObject({ requested: z.boolean() }),
  'herdr.status': herdrResult,
  'herdr.configure': herdrResult,
  'herdr.sessions': herdrSessionsSchema,
  'herdr.read': z.looseObject({ text: str }),
  'herdr.attach': z.looseObject({
    attachmentId: str,
    sessionId: str,
    mode: z.enum(['observe', 'control']),
    flavor: z.enum(['core', 'legacy']),
    cols: count.nullable(),
    rows: count.nullable(),
    resizable: z.boolean(),
  }),
  'herdr.input': okResult,
  'herdr.resize': okResult,
  'herdr.detach': okResult,
  'claude.sessions': z.looseObject({ sessions: z.array(claudeCliSessionSchema) }),
  'claude.read': z.looseObject({ transcript: claudeCliTranscriptSchema }),
  'judge.run': z.looseObject({ text: z.string(), model: z.string().nullable(), truncated: z.boolean(), durationMs: count }),
  // PLQ-572: fields per `op`; the server checks a device's answer again with `deviceReviewResultSchemas`
  'review.git': z.looseObject({
    head: str.optional(),
    tree: str.optional(),
    sha: str.optional(),
    branch: str.optional(),
    exists: z.boolean().optional(),
    files: z
      .array(
        z.looseObject({
          path: str,
          oldPath: str.nullable(),
          change: z.enum(['added', 'modified', 'deleted', 'renamed']),
          additions: count,
          deletions: count,
          binary: z.boolean(),
        }),
      )
      .optional(),
    patches: z.array(z.looseObject({ path: str, patch: str.nullable() })).optional(),
    url: str.optional(),
  }),
} as const satisfies { [M in Exclude<CoreMethod, 'session.read'>]: z.ZodType<CoreResult<M>> } & { 'session.read': z.ZodType };

const isCoreMethod = (m: string): m is CoreMethod => Object.hasOwn(CORE_RESULT_SCHEMAS, m);

/** Validate a method result. Methods this client does not know pass through unchecked. */
export function parseCoreResult(method: string, value: unknown): Parsed<unknown> {
  if (!isCoreMethod(method)) return { status: 'ok', value };
  if (method === 'session.read') return parseSessionRead(value);
  const parsed = CORE_RESULT_SCHEMAS[method].safeParse(value);
  if (!parsed.success) return { status: 'invalid', issues: `${method}: ${summarize(parsed.error)}` };
  return { status: 'ok', value: parsed.data };
}

function parseSessionRead(value: unknown): Parsed<unknown> {
  const parsed = CORE_RESULT_SCHEMAS['session.read'].safeParse(value);
  if (!parsed.success) return { status: 'invalid', issues: `session.read: ${summarize(parsed.error)}` };
  if (parsed.data.format !== 'events') return { status: 'ok', value: parsed.data };
  const events: CoreEvent[] = [];
  for (const raw of parsed.data.events) {
    const e = parseCoreEvent(raw);
    if (e.status === 'invalid') return { status: 'invalid', issues: `session.read: ${e.issues}` };
    if (e.status === 'ok') events.push(e.value);
  }
  return { status: 'ok', value: { ...parsed.data, events } };
}

// ---- envelopes ------------------------------------------------------------------------------------

const idSchema = z.union([z.number(), z.string()]);
const errorObjectSchema = z.looseObject({
  code: z.number().int(),
  message: str,
  data: z.looseObject({ reason: str }).optional(),
}) satisfies z.ZodType<JsonRpcErrorObject>;

export const resultFrameSchema = z.looseObject({ jsonrpc: z.literal('2.0'), id: idSchema, result: z.unknown() });
export const errorFrameSchema = z.looseObject({ jsonrpc: z.literal('2.0'), id: idSchema.nullable(), error: errorObjectSchema });
export const notificationFrameSchema = z.looseObject({ jsonrpc: z.literal('2.0'), method: str, params: z.unknown() });

export type CoreFrame =
  { kind: 'result'; id: JsonRpcId; result: unknown } | { kind: 'error'; id: JsonRpcId | null; error: JsonRpcErrorObject } | { kind: 'notification'; method: string; params: unknown };

/** Classify and check the JSON-RPC envelope of one line the daemon sent (bodies: `parseCore*`). */
export function parseCoreFrame(value: unknown): Parsed<CoreFrame> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 'invalid', issues: 'not a JSON object' };
  const hasId = 'id' in value && value.id !== null && value.id !== undefined;
  if ('method' in value && !hasId) {
    const n = notificationFrameSchema.safeParse(value);
    return n.success ? { status: 'ok', value: { kind: 'notification', method: n.data.method, params: n.data.params } } : { status: 'invalid', issues: summarize(n.error) };
  }
  if ('error' in value) {
    const e = errorFrameSchema.safeParse(value);
    return e.success ? { status: 'ok', value: { kind: 'error', id: e.data.id, error: e.data.error } } : { status: 'invalid', issues: summarize(e.error) };
  }
  if ('result' in value) {
    const r = resultFrameSchema.safeParse(value);
    return r.success ? { status: 'ok', value: { kind: 'result', id: r.data.id, result: r.data.result } } : { status: 'invalid', issues: summarize(r.error) };
  }
  return { status: 'invalid', issues: 'neither a response nor a notification' };
}
