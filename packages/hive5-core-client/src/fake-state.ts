import { randomUUID } from 'node:crypto';
import type { CoreDaemonInfo, CoreRunnerInfo, CoreSessionStatus } from '@hive/contracts';
import { encodeLine } from './ndjson.ts';
import {
  CORE_ERROR,
  CORE_PROTOCOL_VERSION,
  type CoreErrorReason,
  type CoreEvent,
  type CoreEventMap,
  type CoreEventType,
  type CoreNotificationMap,
  type CoreSession,
  type EventsSubscribeParams,
} from './protocol.ts';
import type { Connection, ResolvedFakeOptions, SessionState } from './fake-types.ts';

export class RpcFailure extends Error {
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

export const now = () => new Date().toISOString();
export const clone = <T>(v: T): T => structuredClone(v);

export function matchLabels(have: Record<string, string>, want: Record<string, string>): boolean {
  return Object.entries(want).every(([k, v]) => have[k] === v);
}

export class FakeState {
  readonly opts: ResolvedFakeOptions;
  readonly connections = new Set<Connection>();
  readonly sessions = new Map<string, SessionState>();
  readonly journal: CoreEvent[] = [];
  readonly waiters = new Set<(e: CoreEvent) => void>();
  readonly idleTimers = new Map<string, NodeJS.Timeout>();
  seq = 0;
  daemonId = randomUUID();
  startedAt = now();
  runner: CoreRunnerInfo = { state: 'disabled', server: null, deviceId: null, lastError: null, connectedAt: null, activeRuns: 0, projects: {}, repos: {} };

  constructor(opts: ResolvedFakeOptions) {
    this.opts = opts;
  }

  dropConnections(): void {
    for (const c of this.connections) c.stream.destroy();
    this.connections.clear();
  }

  write(conn: Connection, message: unknown): void {
    if (!conn.stream.destroyed && conn.stream.writable) conn.stream.write(encodeLine(message));
  }

  notify<M extends keyof CoreNotificationMap>(conn: Connection, method: M, params: CoreNotificationMap[M]): void {
    this.write(conn, { jsonrpc: '2.0', method, params });
  }

  info(): CoreDaemonInfo {
    const all = [...this.sessions.values()].map((s) => s.session).filter((s) => s.lifecycle !== 'exited');
    return {
      version: this.opts.version,
      protocol: CORE_PROTOCOL_VERSION,
      pid: process.pid,
      startedAt: this.startedAt,
      stateDir: '/fake/state',
      socket: '/fake/hive5-core.sock',
      sessions: { total: all.length, working: all.filter((s) => s.status === 'working').length, blocked: all.filter((s) => s.status === 'blocked').length },
      runner: this.runner.state === 'disabled' ? null : clone(this.runner),
      isolation: { runAs: false, sandbox: 'none', cgroup: 'none' },
    };
  }

  get(p: Record<string, unknown>): SessionState {
    const id = String(p['sessionId'] ?? '');
    const s = this.sessions.get(id);
    if (!s) throw new RpcFailure(CORE_ERROR.notFound, 'session_not_found', `No session ${id}`);
    return s;
  }

  setStatus(s: SessionState, status: CoreSessionStatus, reason: string | null): void {
    const previous = s.session.status;
    if (previous === status && s.session.statusReason === reason) return;
    s.session.status = status;
    s.session.statusReason = reason;
    s.session.updatedAt = now();
    this.event(s, 'session.status', { status, previous, reason, lifecycle: s.session.lifecycle });
  }

  setLifecycle(s: SessionState, lifecycle: CoreSession['lifecycle']): void {
    if (s.session.lifecycle === lifecycle) return;
    s.session.lifecycle = lifecycle;
    s.session.updatedAt = now();
    if (lifecycle === 'exited' || lifecycle === 'suspended') s.session.pid = null;
    this.event(s, 'session.status', { status: s.session.status, previous: s.session.status, reason: s.session.statusReason, lifecycle });
  }

  event<K extends CoreEventType>(s: SessionState, type: K, data: CoreEventMap[K]): void {
    const event = { seq: ++this.seq, ts: now(), sessionId: s.session.id, type, data } as CoreEvent;
    s.session.lastSeq = event.seq;
    this.#append(event, s.session.labels);
  }

  emitServer<K extends CoreEventType>(type: K, data: CoreEventMap[K]): void {
    this.#append({ seq: ++this.seq, ts: now(), type, data } as CoreEvent, {});
  }

  #append(event: CoreEvent, labels: Record<string, string>): void {
    this.journal.push(event);
    if (this.journal.length > this.opts.journalLimit) this.journal.splice(0, this.journal.length - this.opts.journalLimit);
    for (const conn of this.connections) for (const [subscriptionId, filter] of conn.subscriptions) if (this.matches(filter, event, labels)) this.notify(conn, 'event', { subscriptionId, event });
    for (const w of [...this.waiters]) w(event);
  }

  matches(filter: EventsSubscribeParams, event: CoreEvent, labels?: Record<string, string>): boolean {
    if (filter.types?.length && !filter.types.includes(event.type)) return false;
    if (filter.sessionIds?.length && (!event.sessionId || !filter.sessionIds.includes(event.sessionId))) return false;
    if (filter.labels && Object.keys(filter.labels).length) {
      const l = labels ?? (event.sessionId ? (this.sessions.get(event.sessionId)?.session.labels ?? {}) : {});
      if (!matchLabels(l, filter.labels)) return false;
    }
    return true;
  }
}
