import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { duplexPair, type Duplex } from 'node:stream';
import { CORE_CAPABILITIES, CORE_CONTRACT_REVISION, type AgentRunEvent, type CoreDaemonInfo, type CoreRunnerInfo, type CoreSessionStatus, type TokenUsage } from '@hive/contracts';
import { encodeLine, LineTooLongError, NdjsonDecoder } from './ndjson.ts';
import {
  CORE_ERROR,
  CORE_PROTOCOL_VERSION,
  type CoreApproval,
  type CoreErrorReason,
  type CoreEvent,
  type CoreEventMap,
  type CoreEventType,
  type CoreMethod,
  type CoreMethods,
  type CoreNotificationMap,
  type CoreScreen,
  type CoreSession,
  type EventsSubscribeParams,
  type JsonRpcId,
  type SessionSendMode,
  type SessionStartParams,
} from './protocol.ts';

/**
 * In-process test double of the `hive5-core` daemon that speaks the same NDJSON JSON-RPC protocol
 * (docs/HIVE5-CORE.md). Agent sessions run a scripted "Claude" (`agentScript`), terminal sessions
 * a tiny echo shell. Use it in server/desktop tests instead of the Rust binary:
 *
 * ```ts
 * const core = new FakeCore({ agentScript: async (t) => { t.text('Done'); return { result: 'Done' }; } });
 * const client = await Hive5CoreClient.connect({ connect: () => core.connect(), clientName: 'test', clientVersion: '0' });
 * ```
 *
 * `restart()` simulates a daemon restart: connections drop, running turns end as `interrupted`
 * (or are resumed with `recoveryPrompt`), sessions and the journal survive.
 */

export interface FakeTurnContext {
  readonly session: Readonly<CoreSession>;
  readonly turn: number;
  readonly input: string;
  readonly mode: SessionSendMode | 'start' | 'recovery';
  /** aborted by session.interrupt / kill / restart */
  readonly signal: AbortSignal;
  /** emit a normalized Claude event (agent.event) */
  emit(event: Exclude<AgentRunEvent, { type: 'status' } | { type: 'done' }>): void;
  /** text_delta + message */
  text(text: string): void;
  /** ask-first permission → session becomes `blocked` until session.approve */
  requestApproval(input: { tool: string; input?: unknown; title?: string; detail?: string }): Promise<{ decision: 'allow' | 'deny'; message: string | null }>;
  /** texts delivered with session.send mode 'steer' during this turn */
  readonly steers: string[];
  /** resolves with the next steer message (or rejects when aborted) */
  nextSteer(): Promise<string>;
  sleep(ms: number): Promise<void>;
}

export interface FakeTurnOutcome {
  status?: 'succeeded' | 'failed';
  result?: string | null;
  error?: string | null;
  usage?: TokenUsage | null;
}

export type FakeAgentScript = (turn: FakeTurnContext) => Promise<FakeTurnOutcome | void>;

export interface FakeCoreOptions {
  agentScript?: FakeAgentScript;
  /** keep at most this many events in the journal (older → replay_gap) */
  journalLimit?: number;
  version?: string;
  /** cwd must start with one of these (forbidden_path otherwise); empty = anything */
  workspaceRoots?: string[];
  maxSessions?: number;
  /** pretend the server's methods need this long (ms) */
  latencyMs?: number;
  /** extra `server.hello` features (e.g. `codex`, PLQ-427) */
  extraFeatures?: string[];
  /** contract revision announced in server.hello (default CORE_CONTRACT_REVISION; null = omit it, like a daemon built before PLQ-424) */
  contractRevision?: number | null;
  /** capabilities announced in server.hello (default: all of CORE_CAPABILITIES), e.g. to play a daemon of an older release */
  capabilities?: readonly string[];
}

const defaultScript: FakeAgentScript = async (t) => {
  const reply = `Echo: ${t.input}`;
  t.text(reply);
  return { status: 'succeeded', result: reply, usage: { inputTokens: t.input.length, outputTokens: reply.length } };
};

class RpcFailure extends Error {
  readonly code: number;
  readonly reason: CoreErrorReason;
  readonly extra: Record<string, unknown>;
  constructor(code: number, reason: CoreErrorReason, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.reason = reason;
    this.extra = extra;
  }
}

interface Connection {
  id: string;
  stream: Duplex;
  hello: boolean;
  subscriptions: Map<string, EventsSubscribeParams>;
  attachments: Map<string, { sessionId: string; mode: 'observe' | 'control' }>;
}

interface PendingApproval {
  approval: CoreApproval;
  resolve: (r: { decision: 'allow' | 'deny'; message: string | null }) => void;
}

interface AgentRuntime {
  abort: AbortController | null;
  steers: string[];
  steerWaiters: ((text: string) => void)[];
  queue: { text: string; mode: SessionSendMode }[];
  approvals: Map<string, PendingApproval>;
  recoveryPrompt: string | null;
  running: Promise<void> | null;
}

interface TerminalRuntime {
  lines: string[];
  current: string;
  outputSeq: number;
  exited: boolean;
}

interface SessionState {
  session: CoreSession;
  agent: AgentRuntime | null;
  terminal: TerminalRuntime | null;
  idempotencyKey: string | null;
}

const now = () => new Date().toISOString();
const clone = <T>(v: T): T => structuredClone(v);

export class FakeCore {
  readonly #opts: Required<Omit<FakeCoreOptions, 'workspaceRoots' | 'latencyMs' | 'extraFeatures'>> & { workspaceRoots: string[]; latencyMs: number; extraFeatures: string[] };
  readonly #connections = new Set<Connection>();
  readonly #sessions = new Map<string, SessionState>();
  readonly #journal: CoreEvent[] = [];
  #seq = 0;
  #daemonId = randomUUID();
  #startedAt = now();
  #servers: Server[] = [];
  #runner: CoreRunnerInfo = { state: 'disabled', server: null, deviceId: null, lastError: null, connectedAt: null, activeRuns: 0, projects: {}, repos: {} };
  /** every request received (method + params), for assertions */
  readonly calls: { method: string; params: unknown }[] = [];

  constructor(options: FakeCoreOptions = {}) {
    this.#opts = {
      agentScript: options.agentScript ?? defaultScript,
      journalLimit: options.journalLimit ?? 100_000,
      version: options.version ?? '0.0.0-fake',
      workspaceRoots: options.workspaceRoots ?? [],
      maxSessions: options.maxSessions ?? 64,
      latencyMs: options.latencyMs ?? 0,
      extraFeatures: options.extraFeatures ?? [],
      contractRevision: options.contractRevision === undefined ? CORE_CONTRACT_REVISION : options.contractRevision,
      capabilities: options.capabilities ?? CORE_CAPABILITIES,
    };
  }

  // ---- transports --------------------------------------------------------------------------------

  /** In-memory connection (client end). */
  connect(): Duplex {
    const [client, server] = duplexPair();
    this.#accept(server);
    return client;
  }

  /** Listen on a unix socket path (or named pipe) like the real daemon. */
  async listen(path: string): Promise<Server> {
    const server = createServer((socket) => this.#accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => resolve());
    });
    this.#servers.push(server);
    return server;
  }

  /** Drop every connection (clients see a disconnect). */
  dropConnections(): void {
    for (const c of this.#connections) c.stream.destroy();
    this.#connections.clear();
  }

  /** Simulate a daemon restart (see class docs). */
  async restart(): Promise<void> {
    this.#emitServer('server.stopping', { reason: 'restart' });
    this.dropConnections();
    const recovering: SessionState[] = [];
    for (const s of this.#sessions.values()) {
      if (s.agent?.running) {
        s.agent.abort?.abort(new Error('daemon restart'));
        await s.agent.running.catch(() => {});
        if (s.agent.recoveryPrompt) recovering.push(s);
      }
      if (s.terminal && !s.terminal.exited) this.#exitTerminal(s, null, 'daemon_restart');
      if (s.agent && s.session.lifecycle === 'running') this.#setLifecycle(s, 'suspended');
    }
    this.#daemonId = randomUUID();
    this.#startedAt = now();
    for (const s of recovering) this.#startTurn(s, s.agent!.recoveryPrompt!, 'recovery');
  }

  async close(): Promise<void> {
    for (const s of this.#sessions.values()) s.agent?.abort?.abort(new Error('shutdown'));
    this.dropConnections();
    await Promise.all(this.#servers.map((srv) => new Promise<void>((r) => srv.close(() => r()))));
    this.#servers = [];
  }

  // ---- inspection --------------------------------------------------------------------------------

  get headSeq(): number {
    return this.#seq;
  }

  get journal(): readonly CoreEvent[] {
    return this.#journal;
  }

  sessions(): CoreSession[] {
    return [...this.#sessions.values()].map((s) => clone(s.session));
  }

  get connectionCount(): number {
    return this.#connections.size;
  }

  /** Resolve when a predicate over the journal holds (polling the journal on each event). */
  waitForEvent<K extends CoreEventType>(type: K, pred: (e: CoreEvent<K>) => boolean = () => true, timeoutMs = 5000): Promise<CoreEvent<K>> {
    const found = this.#journal.find((e) => e.type === type && pred(e as CoreEvent<K>)) as CoreEvent<K> | undefined;
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiters.delete(waiter);
        reject(new Error(`FakeCore: no ${type} event within ${timeoutMs} ms`));
      }, timeoutMs);
      const waiter = (e: CoreEvent) => {
        if (e.type === type && pred(e as CoreEvent<K>)) {
          clearTimeout(timer);
          this.#waiters.delete(waiter);
          resolve(e as CoreEvent<K>);
        }
      };
      this.#waiters.add(waiter);
    });
  }
  readonly #waiters = new Set<(e: CoreEvent) => void>();

  // ---- connection handling -----------------------------------------------------------------------

  #accept(stream: Duplex): void {
    const conn: Connection = { id: `c_${randomUUID().slice(0, 8)}`, stream, hello: false, subscriptions: new Map(), attachments: new Map() };
    this.#connections.add(conn);
    const decoder = new NdjsonDecoder();
    stream.on('data', (chunk: Buffer) => {
      let lines: string[];
      try {
        lines = decoder.push(chunk);
      } catch (err) {
        if (err instanceof LineTooLongError) {
          this.#write(conn, { jsonrpc: '2.0', id: null, error: { code: CORE_ERROR.invalidRequest, message: err.message, data: { reason: 'line_too_long' } } });
          stream.end();
          this.#connections.delete(conn);
        }
        return;
      }
      for (const line of lines) void this.#onLine(conn, line);
    });
    const drop = () => {
      this.#connections.delete(conn);
      for (const [attachmentId, a] of conn.attachments) this.#releaseControl(a.sessionId, conn, attachmentId);
    };
    stream.on('close', drop);
    stream.on('error', drop);
  }

  async #onLine(conn: Connection, line: string): Promise<void> {
    let msg: { jsonrpc?: unknown; id?: JsonRpcId | null; method?: unknown; params?: unknown };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      this.#write(conn, { jsonrpc: '2.0', id: null, error: { code: CORE_ERROR.parseError, message: 'Parse error', data: { reason: 'parse_error' } } });
      return;
    }
    if (Array.isArray(msg)) {
      this.#write(conn, { jsonrpc: '2.0', id: null, error: { code: CORE_ERROR.invalidRequest, message: 'Batches are not supported', data: { reason: 'batch_unsupported' } } });
      return;
    }
    const id = msg.id ?? null;
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      this.#write(conn, { jsonrpc: '2.0', id, error: { code: CORE_ERROR.invalidRequest, message: 'Invalid request', data: { reason: 'invalid_request' } } });
      return;
    }
    this.calls.push({ method: msg.method, params: msg.params });
    if (this.#opts.latencyMs) await new Promise((r) => setTimeout(r, this.#opts.latencyMs));
    try {
      if (msg.method !== 'server.hello' && !conn.hello) throw new RpcFailure(CORE_ERROR.unauthorized, 'hello_required', 'server.hello must be the first call');
      const { result, after } = this.#handle(conn, msg.method, (msg.params ?? {}) as Record<string, unknown>);
      if (id !== null) this.#write(conn, { jsonrpc: '2.0', id, result });
      after?.();
    } catch (err) {
      if (id === null) return;
      if (err instanceof RpcFailure) this.#write(conn, { jsonrpc: '2.0', id, error: { code: err.code, message: err.message, data: { reason: err.reason, ...err.extra } } });
      else this.#write(conn, { jsonrpc: '2.0', id, error: { code: CORE_ERROR.internal, message: err instanceof Error ? err.message : String(err), data: { reason: 'internal' } } });
    }
  }

  #write(conn: Connection, message: unknown): void {
    if (!conn.stream.destroyed && conn.stream.writable) conn.stream.write(encodeLine(message));
  }

  #notify<M extends keyof CoreNotificationMap>(conn: Connection, method: M, params: CoreNotificationMap[M]): void {
    this.#write(conn, { jsonrpc: '2.0', method, params });
  }

  // ---- methods -----------------------------------------------------------------------------------

  #handle(conn: Connection, method: string, p: Record<string, unknown>): { result: unknown; after?: () => void } {
    const r = <M extends CoreMethod>(_m: M, result: CoreMethods[M]['result'], after?: () => void) => ({ result, ...(after ? { after } : {}) });
    switch (method) {
      case 'server.hello': {
        if (p['protocol'] !== CORE_PROTOCOL_VERSION) throw new RpcFailure(CORE_ERROR.unauthorized, 'protocol_mismatch', `Unsupported protocol ${String(p['protocol'])}`);
        conn.hello = true;
        return r('server.hello', {
          protocol: CORE_PROTOCOL_VERSION,
          version: this.#opts.version,
          daemonId: this.#daemonId,
          startedAt: this.#startedAt,
          features: ['agent', 'terminal', 'approvals', 'replay', 'runner', ...this.#opts.extraFeatures],
          connectionId: conn.id,
          ...(this.#opts.contractRevision === null ? {} : { contractRevision: this.#opts.contractRevision, capabilities: [...this.#opts.capabilities] }),
        });
      }
      case 'server.status':
        return r('server.status', this.#info());
      case 'server.stop':
        return r('server.stop', { stopping: true }, () => void this.restart());
      case 'rpc.discover':
        return r('rpc.discover', { openrpc: '1.3.2', info: { title: 'hive5-core (fake)', version: this.#opts.version }, methods: [] });

      case 'session.start':
        return this.#start(p as unknown as SessionStartParams);
      case 'session.list': {
        const kind = p['kind'] as string | undefined;
        const labels = (p['labels'] ?? {}) as Record<string, string>;
        const statuses = p['status'] as CoreSessionStatus[] | undefined;
        const includeExited = p['includeExited'] === true;
        const sessions = [...this.#sessions.values()]
          .map((s) => s.session)
          .filter((s) => (!kind || s.kind === kind) && matchLabels(s.labels, labels) && (!statuses || statuses.includes(s.status)) && (includeExited || s.lifecycle !== 'exited'));
        return r('session.list', { sessions: sessions.map(clone) });
      }
      case 'session.get':
        return r('session.get', { session: clone(this.#get(p).session) });
      case 'session.send':
        return this.#send(p);
      case 'session.interrupt': {
        const s = this.#get(p);
        if (s.agent) s.agent.abort?.abort(new Error(String(p['reason'] ?? 'interrupted')));
        else if (s.terminal && !s.terminal.exited) this.#termWrite(s, '^C\r\n$ ');
        return r('session.interrupt', { session: clone(s.session) });
      }
      case 'session.kill': {
        const s = this.#get(p);
        if (s.agent) {
          s.agent.queue = [];
          s.agent.abort?.abort(new Error('killed'));
          for (const pa of s.agent.approvals.values()) pa.resolve({ decision: 'deny', message: 'Session ended' });
        }
        if (s.terminal && !s.terminal.exited) this.#exitTerminal(s, null, 'killed');
        if (s.session.lifecycle !== 'exited') {
          s.session.endedAt = now();
          this.#setLifecycle(s, 'exited');
          this.#event(s, 'session.exited', { exitCode: null, signal: (p['signal'] as string | undefined) ?? 'TERM', reason: 'killed' });
        }
        if (p['remove'] === true) {
          this.#sessions.delete(s.session.id);
          this.#event(s, 'session.removed', {});
          return r('session.kill', { session: null });
        }
        return r('session.kill', { session: clone(s.session) });
      }
      case 'session.read':
        return this.#read(p);
      case 'session.attach': {
        const s = this.#get(p);
        const mode = (p['mode'] as 'observe' | 'control' | undefined) ?? 'observe';
        if (mode === 'control' && s.terminal) {
          const current = s.session.terminal!.controller;
          if (current && current !== conn.id && p['force'] !== true) throw new RpcFailure(CORE_ERROR.invalidState, 'not_controller', 'Another client controls the terminal (use force)');
          if (current && current !== conn.id) this.#takeOver(s, current);
          s.session.terminal!.controller = conn.id;
          this.#event(s, 'terminal.control', { controller: conn.id });
        }
        const attachmentId = `a_${randomUUID().slice(0, 8)}`;
        conn.attachments.set(attachmentId, { sessionId: s.session.id, mode });
        return r('session.attach', { attachmentId, session: clone(s.session), screen: s.terminal ? this.#screen(s) : null });
      }
      case 'session.detach': {
        const attachmentId = String(p['attachmentId'] ?? '');
        if (!conn.attachments.has(attachmentId)) throw new RpcFailure(CORE_ERROR.notFound, 'attachment_not_found', 'No such attachment');
        this.#releaseControl(conn.attachments.get(attachmentId)!.sessionId, conn, attachmentId);
        conn.attachments.delete(attachmentId);
        return r('session.detach', { ok: true });
      }
      case 'session.approve': {
        const s = this.#get(p);
        const requestId = String(p['requestId'] ?? '');
        const pa = s.agent?.approvals.get(requestId);
        if (!pa) {
          const decided = this.#journal.some((e) => e.type === 'approval.resolved' && e.sessionId === s.session.id && (e.data as CoreEventMap['approval.resolved']).requestId === requestId);
          throw decided
            ? new RpcFailure(CORE_ERROR.invalidState, 'already_decided', 'This request has already been decided')
            : new RpcFailure(CORE_ERROR.notFound, 'approval_not_found', 'No such approval request');
        }
        const decision = p['decision'] === 'allow' ? 'allow' : 'deny';
        const message = typeof p['message'] === 'string' ? p['message'] : null;
        this.#resolveApproval(s, pa, decision, message, typeof p['decidedBy'] === 'string' ? p['decidedBy'] : null);
        return r('session.approve', { session: clone(s.session) });
      }
      case 'session.ack': {
        const s = this.#get(p);
        if (s.session.status === 'done' || s.session.status === 'error') this.#setStatus(s, 'idle', null);
        return r('session.ack', { session: clone(s.session) });
      }
      case 'session.update': {
        const s = this.#get(p);
        if (p['name'] !== undefined) s.session.name = (p['name'] as string | null) ?? null;
        for (const [k, v] of Object.entries((p['labels'] ?? {}) as Record<string, string | null>)) {
          if (v === null) delete s.session.labels[k];
          else s.session.labels[k] = v;
        }
        s.session.updatedAt = now();
        this.#event(s, 'session.updated', { session: clone(s.session) });
        return r('session.update', { session: clone(s.session) });
      }

      case 'terminal.input': {
        const s = this.#get(p);
        if (!s.terminal) throw new RpcFailure(CORE_ERROR.invalidState, 'not_terminal', 'This is not a terminal session');
        if (s.terminal.exited) throw new RpcFailure(CORE_ERROR.invalidState, 'session_exited', 'The terminal has exited');
        const controller = s.session.terminal!.controller;
        if (controller && controller !== conn.id) throw new RpcFailure(CORE_ERROR.invalidState, 'not_controller', 'Another client controls the terminal');
        let data = typeof p['data'] === 'string' ? p['data'] : typeof p['dataBase64'] === 'string' ? Buffer.from(p['dataBase64'], 'base64').toString('utf8') : '';
        for (const key of (p['keys'] ?? []) as string[]) data += KEYS[key] ?? '';
        this.#termInput(s, data);
        return r('terminal.input', { ok: true });
      }
      case 'terminal.resize': {
        const s = this.#get(p);
        if (!s.terminal) throw new RpcFailure(CORE_ERROR.invalidState, 'not_terminal', 'This is not a terminal session');
        s.session.terminal!.cols = Number(p['cols']);
        s.session.terminal!.rows = Number(p['rows']);
        return r('terminal.resize', { ok: true });
      }

      case 'events.subscribe': {
        const params = p as EventsSubscribeParams;
        const subscriptionId = `sub_${randomUUID().slice(0, 8)}`;
        const fromSeq = params.fromSeq;
        let replay: CoreEvent[] = [];
        if (fromSeq !== undefined) {
          const oldest = this.#journal[0]?.seq ?? this.#seq + 1;
          if (fromSeq < oldest - 1) throw new RpcFailure(CORE_ERROR.replayGap, 'replay_gap', 'Events after this number are no longer available', { oldestSeq: oldest });
          replay = this.#journal.filter((e) => e.seq > fromSeq && this.#matches(params, e));
        }
        const filter: EventsSubscribeParams = { ...params };
        delete filter.fromSeq;
        return r('events.subscribe', { subscriptionId, headSeq: this.#seq, replayed: replay.length }, () => {
          for (const event of replay) this.#notify(conn, 'event', { subscriptionId, event });
          conn.subscriptions.set(subscriptionId, filter);
        });
      }
      case 'events.unsubscribe': {
        const id = String(p['subscriptionId'] ?? '');
        if (!conn.subscriptions.delete(id)) throw new RpcFailure(CORE_ERROR.notFound, 'subscription_not_found', 'No such subscription');
        return r('events.unsubscribe', { ok: true });
      }

      case 'runner.status':
        return r('runner.status', { runner: clone(this.#runner) });
      case 'runner.configure': {
        const merge = (current: Record<string, string>, patch: unknown) => {
          const next = { ...current };
          for (const [k, v] of Object.entries((patch ?? {}) as Record<string, string | null>)) {
            if (v === null) delete next[k];
            else next[k] = v;
          }
          return next;
        };
        this.#runner = {
          ...this.#runner,
          server: String(p['server'] ?? ''),
          projects: merge(this.#runner.projects, p['projects']),
          repos: merge(this.#runner.repos ?? {}, p['repos']),
          state: p['enable'] === false ? 'disabled' : 'online',
          connectedAt: p['enable'] === false ? null : now(),
          lastError: null,
        };
        return r('runner.configure', { runner: clone(this.#runner) });
      }
      case 'runner.disable': {
        this.#runner = { ...this.#runner, state: 'disabled', connectedAt: null, ...(p['forget'] === true ? { server: null, deviceId: null, projects: {}, repos: {} } : {}) };
        return r('runner.disable', { runner: clone(this.#runner) });
      }
      case 'providers.report':
        return r('providers.report', { requested: this.#runner.state !== 'disabled' });
      default:
        throw new RpcFailure(CORE_ERROR.methodNotFound, 'method_not_found', `Method not found: ${method}`);
    }
  }

  #info(): CoreDaemonInfo {
    const all = [...this.#sessions.values()].map((s) => s.session).filter((s) => s.lifecycle !== 'exited');
    return {
      version: this.#opts.version,
      protocol: CORE_PROTOCOL_VERSION,
      pid: process.pid,
      startedAt: this.#startedAt,
      stateDir: '/fake/state',
      socket: '/fake/hive5-core.sock',
      sessions: { total: all.length, working: all.filter((s) => s.status === 'working').length, blocked: all.filter((s) => s.status === 'blocked').length },
      runner: this.#runner.state === 'disabled' ? null : clone(this.#runner),
      isolation: { runAs: false, sandbox: 'none', cgroup: 'none' },
    };
  }

  #get(p: Record<string, unknown>): SessionState {
    const id = String(p['sessionId'] ?? '');
    const s = this.#sessions.get(id);
    if (!s) throw new RpcFailure(CORE_ERROR.notFound, 'session_not_found', `No session ${id}`);
    return s;
  }

  #start(p: SessionStartParams): { result: CoreMethods['session.start']['result']; after?: () => void } {
    if (p.idempotencyKey) {
      const existing = [...this.#sessions.values()].find((s) => s.idempotencyKey === p.idempotencyKey);
      if (existing) return { result: { session: clone(existing.session), created: false } };
    }
    if (typeof p.cwd !== 'string' || !p.cwd.startsWith('/')) throw new RpcFailure(CORE_ERROR.invalidParams, 'invalid_cwd', 'cwd must be an absolute path');
    if (this.#opts.workspaceRoots.length && !this.#opts.workspaceRoots.some((root) => p.cwd === root || p.cwd.startsWith(`${root.replace(/\/$/, '')}/`)))
      throw new RpcFailure(CORE_ERROR.forbiddenPath, 'cwd_forbidden', 'The working directory is outside the allowed directories');
    for (const key of Object.keys(p.env ?? {}))
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || DENIED_ENV.has(key)) throw new RpcFailure(CORE_ERROR.invalidParams, 'invalid_env', `Environment variable not allowed: ${key}`);
    const alive = [...this.#sessions.values()].filter((s) => s.session.lifecycle !== 'exited').length;
    if (alive >= this.#opts.maxSessions) throw new RpcFailure(CORE_ERROR.limit, 'max_sessions', 'Session limit reached');
    if (p.kind !== 'agent' && p.kind !== 'terminal') throw new RpcFailure(CORE_ERROR.invalidParams, 'invalid_kind', 'kind must be agent or terminal');

    const ts = now();
    const session: CoreSession = {
      id: `s_${randomUUID()}`,
      kind: p.kind,
      name: p.name ?? null,
      labels: { ...(p.labels ?? {}) },
      status: 'idle',
      statusReason: null,
      lifecycle: 'running',
      cwd: p.cwd,
      pid: 10_000 + this.#sessions.size,
      createdAt: ts,
      updatedAt: ts,
      endedAt: null,
      lastSeq: 0,
      isolation: { uid: null, sandbox: 'none', envKeys: Object.keys(p.env ?? {}).sort(), cgroup: 'none' },
      pendingApprovals: [],
      agent:
        p.kind === 'agent'
          ? {
              model: p.agent.model ?? null,
              permissionMode: p.agent.permissionMode,
              claudeSessionId: p.agent.resume ?? null,
              turns: 0,
              turnInProgress: false,
              queued: 0,
              usage: null,
              lastResult: null,
              lastError: null,
            }
          : null,
      terminal: p.kind === 'terminal' ? { command: p.terminal?.command ?? ['sh'], cols: p.terminal?.cols ?? 80, rows: p.terminal?.rows ?? 24, title: null, exitCode: null, controller: null } : null,
    };
    const state: SessionState = {
      session,
      agent: p.kind === 'agent' ? { abort: null, steers: [], steerWaiters: [], queue: [], approvals: new Map(), recoveryPrompt: p.agent.recoveryPrompt ?? null, running: null } : null,
      terminal: p.kind === 'terminal' ? { lines: [], current: '$ ', outputSeq: 0, exited: false } : null,
      idempotencyKey: p.idempotencyKey ?? null,
    };
    this.#sessions.set(session.id, state);
    this.#event(state, 'session.created', { session: clone(session) });
    const prompt = p.kind === 'agent' ? p.agent.prompt : undefined;
    return {
      result: { session: clone(session), created: true },
      after: () => {
        if (prompt) this.#startTurn(state, prompt, 'start');
      },
    };
  }

  #send(p: Record<string, unknown>): { result: CoreMethods['session.send']['result']; after?: () => void } {
    const s = this.#get(p);
    const text = String(p['text'] ?? '');
    if (s.session.lifecycle === 'exited') throw new RpcFailure(CORE_ERROR.invalidState, 'session_exited', 'The session has exited');
    if (s.terminal) {
      this.#termInput(s, text + (p['enter'] === true ? '\r' : ''));
      return { result: { session: clone(s.session), turn: null, queued: false } };
    }
    const a = s.agent!;
    const mode = (p['mode'] as SessionSendMode | undefined) ?? 'steer';
    const busy = s.session.agent!.turnInProgress;
    if (!busy) {
      const turn = s.session.agent!.turns + 1;
      return { result: { session: clone(s.session), turn, queued: false }, after: () => this.#startTurn(s, text, mode) };
    }
    if (mode === 'queue') {
      a.queue.push({ text, mode });
      s.session.agent!.queued = a.queue.length;
      return { result: { session: clone(s.session), turn: null, queued: true } };
    }
    if (mode === 'interrupt') {
      a.queue.unshift({ text, mode });
      s.session.agent!.queued = a.queue.length;
      a.abort?.abort(new Error('interrupted by send'));
      return { result: { session: clone(s.session), turn: null, queued: true } };
    }
    a.steers.push(text);
    const waiter = a.steerWaiters.shift();
    waiter?.(text);
    return { result: { session: clone(s.session), turn: s.session.agent!.turns, queued: false } };
  }

  #read(p: Record<string, unknown>): { result: CoreMethods['session.read']['result'] } {
    const s = this.#get(p);
    const format = (p['format'] as string | undefined) ?? 'events';
    if (format === 'screen') {
      if (!s.terminal) throw new RpcFailure(CORE_ERROR.invalidState, 'not_terminal', 'Only terminal sessions have a screen');
      return { result: { format: 'screen', screen: this.#screen(s, Number(p['scrollbackLines'] ?? 0)) } };
    }
    const events = this.#journal.filter((e) => e.sessionId === s.session.id);
    if (format === 'transcript') {
      const parts: string[] = [];
      for (const e of events) {
        if (e.type === 'agent.turn.started') parts.push(`## User\n\n${(e.data as CoreEventMap['agent.turn.started']).input}`);
        if (e.type === 'agent.event') {
          const ev = (e.data as CoreEventMap['agent.event']).event;
          if (ev.type === 'message') parts.push(`## Claude\n\n${ev.text}`);
          if (ev.type === 'tool_use') parts.push(`> tool ${ev.name}: ${JSON.stringify(ev.input)}`);
        }
      }
      return { result: { format: 'transcript', text: parts.join('\n\n') } };
    }
    const fromSeq = Number(p['fromSeq'] ?? 0);
    const limit = Math.min(Number(p['limit'] ?? 500), 5000);
    const after = events.filter((e) => e.seq > fromSeq);
    const page = after.slice(0, limit);
    return { result: { format: 'events', events: page, nextSeq: page.at(-1)?.seq ?? fromSeq, more: after.length > page.length } };
  }

  // ---- agent turns -------------------------------------------------------------------------------

  #startTurn(s: SessionState, input: string, mode: SessionSendMode | 'start' | 'recovery'): void {
    const a = s.agent!;
    const info = s.session.agent!;
    info.turns += 1;
    info.turnInProgress = true;
    const turn = info.turns;
    a.abort = new AbortController();
    a.steers = [];
    const signal = a.abort.signal;
    if (s.session.lifecycle !== 'running') this.#setLifecycle(s, 'running');
    this.#event(s, 'agent.turn.started', { turn, input, mode });
    this.#setStatus(s, 'working', null);
    if (!info.claudeSessionId) {
      info.claudeSessionId = randomUUID();
      this.#event(s, 'agent.claude_session', { claudeSessionId: info.claudeSessionId });
    }
    const ctx: FakeTurnContext = {
      session: s.session,
      turn,
      input,
      mode,
      signal,
      emit: (event) => {
        if (!signal.aborted) this.#event(s, 'agent.event', { turn, event });
      },
      text: (text) => {
        if (signal.aborted) return;
        this.#event(s, 'agent.event', { turn, event: { type: 'text_delta', text } });
        this.#event(s, 'agent.event', { turn, event: { type: 'message', text } });
      },
      requestApproval: (req) => this.#requestApproval(s, req, signal),
      steers: a.steers,
      nextSteer: () =>
        new Promise<string>((resolve, reject) => {
          if (signal.aborted) return reject(signal.reason as Error);
          a.steerWaiters.push(resolve);
          signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
        }),
      sleep: (ms) =>
        new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, ms);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              reject(signal.reason as Error);
            },
            { once: true },
          );
        }),
    };
    a.running = (async () => {
      let outcome: FakeTurnOutcome | void = undefined;
      let failure: string | null = null;
      try {
        outcome = await this.#opts.agentScript(ctx);
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
      for (const pa of a.approvals.values()) this.#resolveApproval(s, pa, 'deny', 'Turn interrupted', null, 'cancelled');
      const aborted = signal.aborted;
      const reason = aborted ? String((signal.reason as Error | undefined)?.message ?? 'interrupted') : null;
      const status: CoreEventMap['agent.turn.finished']['status'] = aborted
        ? reason === 'daemon restart'
          ? 'interrupted'
          : 'cancelled'
        : failure || outcome?.status === 'failed'
          ? 'failed'
          : 'succeeded';
      const result = status === 'succeeded' ? (outcome?.result ?? null) : null;
      const error =
        status === 'failed' ? (failure ?? outcome?.error ?? 'The turn failed') : status === 'cancelled' ? 'Cancelled' : status === 'interrupted' ? 'Interrupted by a hive5-core restart' : null;
      const usage = outcome?.usage ?? null;
      info.turnInProgress = false;
      info.lastResult = result;
      info.lastError = error;
      if (usage) info.usage = usage;
      a.abort = null;
      a.running = null;
      this.#event(s, 'agent.turn.finished', { turn, status, result, error, usage, claudeSessionId: info.claudeSessionId });
      if (s.session.lifecycle === 'exited') return;
      const next = status === 'interrupted' ? undefined : a.queue.shift();
      info.queued = a.queue.length;
      if (next) {
        this.#startTurn(s, next.text, next.mode);
        return;
      }
      if (status === 'succeeded') this.#setStatus(s, 'done', null);
      else if (status === 'cancelled') this.#setStatus(s, 'idle', 'interrupted');
      else this.#setStatus(s, 'error', error);
    })();
  }

  #requestApproval(s: SessionState, req: { tool: string; input?: unknown; title?: string; detail?: string }, signal: AbortSignal): Promise<{ decision: 'allow' | 'deny'; message: string | null }> {
    if (signal.aborted) return Promise.resolve({ decision: 'deny', message: 'Turn interrupted' });
    const approval: CoreApproval = {
      requestId: `ap_${randomUUID().slice(0, 12)}`,
      sessionId: s.session.id,
      tool: req.tool,
      input: req.input ?? {},
      toolUseId: null,
      title: req.title ?? `${req.tool}`,
      detail: req.detail ?? null,
      createdAt: now(),
    };
    return new Promise((resolve) => {
      s.agent!.approvals.set(approval.requestId, { approval, resolve });
      s.session.pendingApprovals = [...s.agent!.approvals.values()].map((x) => x.approval);
      this.#event(s, 'approval.requested', { approval: clone(approval) });
      this.#setStatus(s, 'blocked', approval.title);
    });
  }

  #resolveApproval(s: SessionState, pa: PendingApproval, decision: 'allow' | 'deny', message: string | null, decidedBy: string | null, as?: 'cancelled'): void {
    const a = s.agent!;
    if (!a.approvals.delete(pa.approval.requestId)) return;
    s.session.pendingApprovals = [...a.approvals.values()].map((x) => x.approval);
    this.#event(s, 'approval.resolved', { requestId: pa.approval.requestId, decision: as ?? decision, message, decidedBy });
    if (a.approvals.size === 0 && s.session.status === 'blocked' && s.session.agent!.turnInProgress) this.#setStatus(s, 'working', null);
    pa.resolve({ decision, message });
  }

  // ---- terminals ---------------------------------------------------------------------------------

  #termInput(s: SessionState, data: string): void {
    const t = s.terminal!;
    for (const ch of data) {
      if (ch === '\r' || ch === '\n') {
        const cmd = t.current.replace(/^\$ /, '');
        this.#termWrite(s, '\r\n');
        if (cmd.trim() === 'exit') {
          this.#exitTerminal(s, 0, null);
          return;
        }
        if (cmd.trim()) this.#termWrite(s, `${cmd}\r\n`);
        this.#termWrite(s, '$ ');
      } else if (ch === '\u0003') {
        this.#termWrite(s, '^C\r\n$ ');
      } else if (ch === '\u0004') {
        this.#exitTerminal(s, 0, null);
        return;
      } else this.#termWrite(s, ch);
    }
  }

  /** append output to the fake screen and stream it to attached clients */
  #termWrite(s: SessionState, out: string): void {
    const t = s.terminal!;
    for (const ch of out) {
      if (ch === '\n') {
        t.lines.push(t.current);
        t.current = '';
      } else if (ch !== '\r') t.current += ch;
    }
    if (t.lines.length > 5000) t.lines.splice(0, t.lines.length - 5000);
    t.outputSeq += 1;
    const dataBase64 = Buffer.from(out, 'utf8').toString('base64');
    for (const conn of this.#connections)
      for (const [attachmentId, a] of conn.attachments)
        if (a.sessionId === s.session.id) this.#notify(conn, 'terminal.output', { attachmentId, sessionId: s.session.id, outputSeq: t.outputSeq, dataBase64 });
    if (s.session.status !== 'working') this.#setStatus(s, 'working', null);
    clearTimeout(this.#idleTimers.get(s.session.id));
    this.#idleTimers.set(
      s.session.id,
      setTimeout(() => {
        if (!t.exited && s.session.status === 'working') this.#setStatus(s, 'idle', null);
      }, 50).unref(),
    );
  }
  readonly #idleTimers = new Map<string, NodeJS.Timeout>();

  #screen(s: SessionState, scrollback = 0): CoreScreen {
    const t = s.terminal!;
    const info = s.session.terminal!;
    const all = [...t.lines, t.current];
    const visible = all.slice(-(info.rows + Math.max(0, scrollback)));
    return {
      cols: info.cols,
      rows: info.rows,
      lines: visible.map((l) => l.trimEnd()),
      cursor: { row: Math.min(visible.length, info.rows) - 1, col: t.current.length, visible: !t.exited },
      title: info.title,
      outputSeq: t.outputSeq,
    };
  }

  #exitTerminal(s: SessionState, code: number | null, reason: string | null): void {
    const t = s.terminal!;
    if (t.exited) return;
    t.exited = true;
    clearTimeout(this.#idleTimers.get(s.session.id));
    s.session.terminal!.exitCode = code;
    s.session.endedAt = now();
    this.#setLifecycle(s, 'exited');
    this.#event(s, 'session.exited', { exitCode: code, signal: null, reason });
    this.#setStatus(s, code === 0 ? 'done' : 'error', reason);
    for (const conn of this.#connections)
      for (const [attachmentId, a] of [...conn.attachments]) {
        if (a.sessionId !== s.session.id) continue;
        conn.attachments.delete(attachmentId);
        this.#notify(conn, 'session.detached', { attachmentId, sessionId: s.session.id, reason: 'exited' });
      }
  }

  #takeOver(s: SessionState, previous: string): void {
    for (const conn of this.#connections) {
      if (conn.id !== previous) continue;
      for (const [attachmentId, a] of [...conn.attachments]) {
        if (a.sessionId !== s.session.id || a.mode !== 'control') continue;
        conn.attachments.delete(attachmentId);
        this.#notify(conn, 'session.detached', { attachmentId, sessionId: s.session.id, reason: 'taken_over' });
      }
    }
  }

  #releaseControl(sessionId: string, conn: Connection, attachmentId: string): void {
    const s = this.#sessions.get(sessionId);
    const a = conn.attachments.get(attachmentId);
    if (!s?.session.terminal || !a || a.mode !== 'control') return;
    if (s.session.terminal.controller === conn.id) {
      s.session.terminal.controller = null;
      this.#event(s, 'terminal.control', { controller: null });
    }
  }

  // ---- state & events ----------------------------------------------------------------------------

  #setStatus(s: SessionState, status: CoreSessionStatus, reason: string | null): void {
    const previous = s.session.status;
    if (previous === status && s.session.statusReason === reason) return;
    s.session.status = status;
    s.session.statusReason = reason;
    s.session.updatedAt = now();
    this.#event(s, 'session.status', { status, previous, reason, lifecycle: s.session.lifecycle });
  }

  #setLifecycle(s: SessionState, lifecycle: CoreSession['lifecycle']): void {
    if (s.session.lifecycle === lifecycle) return;
    s.session.lifecycle = lifecycle;
    s.session.updatedAt = now();
    if (lifecycle === 'exited' || lifecycle === 'suspended') s.session.pid = null;
    this.#event(s, 'session.status', { status: s.session.status, previous: s.session.status, reason: s.session.statusReason, lifecycle });
  }

  #event<K extends CoreEventType>(s: SessionState, type: K, data: CoreEventMap[K]): void {
    const event = { seq: ++this.#seq, ts: now(), sessionId: s.session.id, type, data } as CoreEvent;
    s.session.lastSeq = event.seq;
    this.#append(event, s.session.labels);
  }

  #emitServer<K extends CoreEventType>(type: K, data: CoreEventMap[K]): void {
    this.#append({ seq: ++this.#seq, ts: now(), type, data } as CoreEvent, {});
  }

  #append(event: CoreEvent, labels: Record<string, string>): void {
    this.#journal.push(event);
    if (this.#journal.length > this.#opts.journalLimit) this.#journal.splice(0, this.#journal.length - this.#opts.journalLimit);
    for (const conn of this.#connections) for (const [subscriptionId, filter] of conn.subscriptions) if (this.#matches(filter, event, labels)) this.#notify(conn, 'event', { subscriptionId, event });
    for (const w of [...this.#waiters]) w(event);
  }

  #matches(filter: EventsSubscribeParams, event: CoreEvent, labels?: Record<string, string>): boolean {
    if (filter.types?.length && !filter.types.includes(event.type)) return false;
    if (filter.sessionIds?.length && (!event.sessionId || !filter.sessionIds.includes(event.sessionId))) return false;
    if (filter.labels && Object.keys(filter.labels).length) {
      const l = labels ?? (event.sessionId ? (this.#sessions.get(event.sessionId)?.session.labels ?? {}) : {});
      if (!matchLabels(l, filter.labels)) return false;
    }
    return true;
  }
}

function matchLabels(have: Record<string, string>, want: Record<string, string>): boolean {
  return Object.entries(want).every(([k, v]) => have[k] === v);
}

/** env names the daemon never passes to a session (HIVE5-CORE.md §7.2) */
const DENIED_ENV = new Set(['DATABASE_URL', 'SESSION_SECRET', 'GOOGLE_CLIENT_SECRET', 'HIVE_SECRETS_FILE', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS']);

const KEYS: Record<string, string> = {
  Enter: '\r',
  'C-c': '\u0003',
  'C-d': '\u0004',
  Tab: '\t',
  Esc: '\u001b',
  Up: '\u001b[A',
  Down: '\u001b[B',
  Right: '\u001b[C',
  Left: '\u001b[D',
  Backspace: '\u007f',
};
