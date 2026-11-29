import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { CORE_LABELS, type AgentRunEvent, type Id, type TokenUsage } from '@hive/contracts';
import { CORE_ERROR, CoreIncompatibleError, CoreRpcError, Hive5CoreClient, type CoreApproval, type CoreEvent, type CoreSession, type CoreSubscription } from '@hive/hive5-core-client';
import type { Db, Logger } from '../../sdk.ts';
import { getCoreCursor, setCoreCursor, setCoreLastSeq } from './runtime-repo.ts';

/**
 * Connection of hive-server to the hive5-core daemon (docs/HIVE5-CORE.md §11): one client, one
 * event subscription for all server sessions (`hive.source = server`), events routed to the run
 * they belong to (label `hive.runId`), a persisted global cursor so a restarted hive-server
 * replays what it missed, and per-run dedupe by daemon seq.
 */

/** HIVE_AGENT_RUNTIME: core = always hive5-core, sdk = in-process Agent SDK, auto = core when the socket answers. */
export type AgentRuntimeMode = 'core' | 'sdk' | 'auto';

export function runtimeMode(env: NodeJS.ProcessEnv = process.env): AgentRuntimeMode {
  const v = (env['HIVE_AGENT_RUNTIME'] ?? '').trim().toLowerCase();
  return v === 'core' || v === 'sdk' ? v : 'auto';
}

/** Socket of the server's daemon: HIVE5_CORE_SOCKET, else <HIVE_DATA_DIR>/core/run/hive5-core.sock (§2.3). */
export function coreSocketPath(dataDir: string, env: NodeJS.ProcessEnv = process.env): string {
  return env['HIVE5_CORE_SOCKET'] || join(env['HIVE5_CORE_STATE_DIR'] || join(dataDir, 'core'), 'run', 'hive5-core.sock');
}

export const SERVER_SOURCE = 'server';

/** Outcome of a session turn as the run manager needs it. */
export interface CoreTurnOutcome {
  status: 'succeeded' | 'failed' | 'cancelled';
  result: string | null;
  error: string | null;
  usage: TokenUsage | null;
  claudeSessionId: string | null;
  /** PLQ-436: a daemon restart interrupted the turn and no recovery turn followed — the run waits for „Kontynuuj” */
  interrupted?: 'restart';
}

/** What a bound run receives. */
export interface CoreRunHandlers {
  event(event: Exclude<AgentRunEvent, { type: 'status' } | { type: 'done' }>): void;
  approval(approval: CoreApproval): void;
  approvalResolved(requestId: string, decision: 'allow' | 'deny' | 'cancelled'): void;
  done(outcome: CoreTurnOutcome): void;
}

interface Binding {
  runId: Id;
  sessionId: string | null;
  /** last daemon seq processed for this run (persisted as agent_runs.core_last_seq) */
  lastSeq: number;
  persistedSeq: number;
  finished: boolean;
  handlers: CoreRunHandlers;
  /** `interrupted` turn waiting for the recovery turn (daemon restart) */
  interruptTimer: NodeJS.Timeout | null;
}

export interface CoreBridgeOptions {
  socketPath: string;
  db: Db;
  log: Logger;
  /** custom transport (tests) */
  connect?: () => Duplex | Promise<Duplex>;
  clientVersion?: string;
  /** how long an `interrupted` turn waits for the daemon's recovery turn (ms) */
  recoveryWaitMs?: number;
  /** don't retry connecting more often than this after a failure (auto mode) */
  retryAfterMs?: number;
}

const ORPHAN_TTL_MS = 60_000;
const MAX_ORPHANS_PER_SESSION = 2000;
const CURSOR_FLUSH_MS = 1000;

export class CoreBridge {
  readonly #o: Required<Omit<CoreBridgeOptions, 'connect'>> & Pick<CoreBridgeOptions, 'connect'>;
  #client: Hive5CoreClient | null = null;
  #connecting: Promise<Hive5CoreClient | null> | null = null;
  #failedAt = 0;
  #sub: CoreSubscription | null = null;
  #subscribing: Promise<void> | null = null;
  #daemonId: string | null = null;
  #savedCursor = 0;
  readonly #bindings = new Map<Id, Binding>();
  readonly #sessionToRun = new Map<string, Id>();
  readonly #orphans = new Map<string, { at: number; events: CoreEvent[] }>();
  #flushTimer: NodeJS.Timeout | null = null;
  #closed = false;

  constructor(opts: CoreBridgeOptions) {
    this.#o = { clientVersion: '1.0.0', recoveryWaitMs: 5000, retryAfterMs: 10_000, ...opts };
  }

  get connected(): boolean {
    return this.#client?.connected ?? false;
  }

  get client(): Hive5CoreClient | null {
    return this.#client;
  }

  /** Connect (once; failures are remembered for `retryAfterMs`). Returns null when the daemon is unreachable. */
  async connect(options: { force?: boolean } = {}): Promise<Hive5CoreClient | null> {
    if (this.#closed) return null;
    if (this.#client) return this.#client;
    if (!options.force && this.#failedAt && Date.now() - this.#failedAt < this.#o.retryAfterMs) return null;
    this.#connecting ??= (async () => {
      try {
        const client = await Hive5CoreClient.connect({
          ...(this.#o.connect ? { connect: this.#o.connect } : { socketPath: this.#o.socketPath }),
          clientName: 'hive-server',
          clientVersion: this.#o.clientVersion,
          requestTimeoutMs: 30_000,
          reconnect: { initialDelayMs: 250, maxDelayMs: 5000 },
        });
        this.#daemonId = client.hello.daemonId;
        client.on('reconnect', (hello) => void this.#onReconnect(hello.daemonId));
        client.on('disconnect', (err) => this.#o.log.warn({ err: err?.message }, 'hive5-core connection lost'));
        client.on('close', () => {
          if (this.#client === client) {
            this.#client = null;
            this.#sub = null;
          }
        });
        this.#client = client;
        this.#failedAt = 0;
        this.#o.log.info({ socket: this.#o.socketPath, daemon: client.hello.version, daemonId: client.hello.daemonId }, 'connected to hive5-core');
        return client;
      } catch (err) {
        this.#failedAt = Date.now();
        if (err instanceof CoreIncompatibleError) this.#o.log.warn({ socket: this.#o.socketPath, compatibility: err.compatibility, core: err.coreVersion }, err.message);
        else this.#o.log.debug({ err, socket: this.#o.socketPath }, 'hive5-core not reachable');
        return null;
      } finally {
        this.#connecting = null;
      }
    })();
    return this.#connecting;
  }

  /** Connected client with the event subscription running. */
  async ready(): Promise<Hive5CoreClient | null> {
    const client = await this.connect();
    if (!client) return null;
    await this.startSubscription();
    return this.#client;
  }

  /** Start the shared subscription (from the persisted cursor of this daemon). Idempotent. */
  async startSubscription(): Promise<void> {
    const client = this.#client;
    if (!client || this.#sub) return;
    this.#subscribing ??= (async () => {
      const daemonId = client.hello.daemonId;
      const cursor = await getCoreCursor(this.#o.db, daemonId);
      this.#savedCursor = cursor ?? 0;
      this.#sub = await client.subscribe({
        ...(cursor !== null ? { fromSeq: cursor } : {}),
        labels: { [CORE_LABELS.source]: SERVER_SOURCE },
        onEvent: (e) => this.#route(e),
        onGap: (info) => {
          this.#o.log.warn(info, 'hive5-core journal gap — resyncing server sessions');
          void this.resync();
        },
      });
      // first contact with this daemon: start counting from its head
      if (cursor === null) await setCoreCursor(this.#o.db, daemonId, this.#sub.headSeq);
      this.#flushTimer ??= setInterval(() => void this.flush().catch((err) => this.#o.log.warn({ err }, 'saving hive5-core cursor failed')), CURSOR_FLUSH_MS);
      this.#flushTimer.unref();
    })().finally(() => (this.#subscribing = null));
    await this.#subscribing;
  }

  /** seq of the last event delivered to the bridge (0 before subscribing) */
  get lastSeq(): number {
    return this.#sub?.lastSeq ?? 0;
  }

  /** Route a run's events to `handlers`. `lastSeq` = events with seq ≤ it were already processed. */
  bind(runId: Id, input: { sessionId: string | null; lastSeq?: number; handlers: CoreRunHandlers }): void {
    const previous = this.#bindings.get(runId);
    if (previous?.interruptTimer) clearTimeout(previous.interruptTimer);
    const b: Binding = { runId, sessionId: input.sessionId, lastSeq: input.lastSeq ?? 0, persistedSeq: input.lastSeq ?? 0, finished: false, handlers: input.handlers, interruptTimer: null };
    this.#bindings.set(runId, b);
    if (input.sessionId) this.setSession(runId, input.sessionId);
  }

  /** The session of a bound run became known (session.start answered) — deliver early events. */
  setSession(runId: Id, sessionId: string): void {
    const b = this.#bindings.get(runId);
    if (b) b.sessionId = sessionId;
    this.#sessionToRun.set(sessionId, runId);
    const early = this.#orphans.get(sessionId);
    if (early) {
      this.#orphans.delete(sessionId);
      for (const e of early.events) this.#route(e);
    }
  }

  unbind(runId: Id): void {
    const b = this.#bindings.get(runId);
    if (!b) return;
    if (b.interruptTimer) clearTimeout(b.interruptTimer);
    this.#bindings.delete(runId);
    if (b.sessionId) this.#sessionToRun.delete(b.sessionId);
    if (b.lastSeq > b.persistedSeq) void setCoreLastSeq(this.#o.db, runId, b.lastSeq).catch(() => {});
  }

  isBound(runId: Id): boolean {
    return this.#bindings.has(runId);
  }

  #route(e: CoreEvent): void {
    const sessionId = e.sessionId;
    if (!sessionId) return;
    let runId = this.#sessionToRun.get(sessionId);
    if (!runId && (e.type === 'session.created' || e.type === 'session.updated')) {
      const label = e.data.session.labels[CORE_LABELS.runId];
      if (label && this.#bindings.has(label)) {
        runId = label;
        this.setSession(label, sessionId);
      }
    }
    const b = runId ? this.#bindings.get(runId) : undefined;
    if (!b) {
      this.#orphan(sessionId, e);
      return;
    }
    if (e.seq <= b.lastSeq || b.finished) return;
    b.lastSeq = e.seq;
    try {
      this.#dispatch(b, e);
    } catch (err) {
      this.#o.log.error({ err, runId: b.runId, type: e.type }, 'handling hive5-core event failed');
    }
  }

  #orphan(sessionId: string, e: CoreEvent): void {
    const now = Date.now();
    for (const [id, o] of this.#orphans) if (now - o.at > ORPHAN_TTL_MS) this.#orphans.delete(id);
    const o = this.#orphans.get(sessionId) ?? { at: now, events: [] };
    if (o.events.length < MAX_ORPHANS_PER_SESSION) o.events.push(e);
    this.#orphans.set(sessionId, o);
  }

  #dispatch(b: Binding, e: CoreEvent): void {
    switch (e.type) {
      case 'agent.event':
        b.handlers.event(e.data.event);
        return;
      case 'agent.turn.started':
        if (b.interruptTimer) {
          // the daemon resumed the interrupted turn (recovery prompt) — the run goes on
          clearTimeout(b.interruptTimer);
          b.interruptTimer = null;
          b.handlers.event({ type: 'thinking', text: 'Hive5 Core wznowił pracę agenta po restarcie.' });
        }
        return;
      case 'approval.requested':
        b.handlers.approval(e.data.approval);
        return;
      case 'approval.resolved':
        b.handlers.approvalResolved(e.data.requestId, e.data.decision);
        return;
      case 'agent.turn.finished': {
        const d = e.data;
        if (d.status === 'interrupted') {
          if (b.interruptTimer) clearTimeout(b.interruptTimer);
          b.interruptTimer = setTimeout(() => {
            b.interruptTimer = null;
            this.#finish(b, {
              status: 'failed',
              result: d.result,
              error: d.error ?? 'Przebieg przerwany przez restart Hive5 Core',
              usage: d.usage,
              claudeSessionId: d.claudeSessionId,
              interrupted: 'restart',
            });
          }, this.#o.recoveryWaitMs);
          b.interruptTimer.unref?.();
          return;
        }
        this.#finish(b, { status: d.status, result: d.result, error: d.error, usage: d.usage, claudeSessionId: d.claudeSessionId });
        return;
      }
      case 'session.exited':
        if (!b.finished && !b.interruptTimer) {
          this.#finish(b, {
            status: 'failed',
            result: null,
            error: e.data.reason ? `Sesja agenta zakończyła się (${e.data.reason})` : 'Sesja agenta zakończyła się nieoczekiwanie',
            usage: null,
            claudeSessionId: null,
          });
        }
        return;
      case 'session.removed':
        if (!b.finished) this.#finish(b, { status: 'failed', result: null, error: 'Sesja agenta została usunięta z Hive5 Core', usage: null, claudeSessionId: null });
        return;
      default:
        return;
    }
  }

  #finish(b: Binding, outcome: CoreTurnOutcome): void {
    if (b.finished) return;
    b.finished = true;
    void setCoreLastSeq(this.#o.db, b.runId, b.lastSeq)
      .then(() => (b.persistedSeq = b.lastSeq))
      .catch(() => {});
    b.handlers.done(outcome);
  }

  /** Finish a bound run from the session's final state (missed events, journal gap). */
  finishFromSession(runId: Id, session: CoreSession | null): boolean {
    const b = this.#bindings.get(runId);
    if (!b || b.finished) return false;
    if (!session) {
      this.#finish(b, { status: 'failed', result: null, error: 'Sesja agenta zaginęła po restarcie Hive5 Core', usage: null, claudeSessionId: null });
      return true;
    }
    const agent = session.agent;
    if (agent?.turnInProgress || session.pendingApprovals.length > 0) return false;
    const status = session.status === 'done' ? 'succeeded' : session.status === 'error' ? 'failed' : session.statusReason === 'killed' || session.status === 'idle' ? 'cancelled' : null;
    if (!status) return false;
    this.#finish(b, {
      status,
      result: agent?.lastResult ?? null,
      error: status === 'failed' ? (agent?.lastError ?? session.statusReason ?? 'Przebieg nie powiódł się') : status === 'cancelled' ? (session.statusReason ?? 'Anulowano') : null,
      usage: agent?.usage ?? null,
      claudeSessionId: agent?.claudeSessionId ?? null,
    });
    return true;
  }

  /**
   * Check every bound run against the daemon: finished sessions whose final events were lost
   * (journal gap, replaced daemon) are finished from their state; vanished sessions fail.
   */
  async resync(options: { waitForReplayMs?: number } = {}): Promise<void> {
    const client = this.#client;
    if (!client) return;
    for (const b of [...this.#bindings.values()]) {
      if (b.finished) continue;
      let session: CoreSession | null = null;
      try {
        if (b.sessionId) session = await client.getSession(b.sessionId);
        else {
          const found = await client.listSessions({ labels: { [CORE_LABELS.runId]: b.runId }, includeExited: true });
          session = found[0] ?? null;
          if (session) this.setSession(b.runId, session.id);
        }
      } catch (err) {
        if (!(err instanceof CoreRpcError && err.code === CORE_ERROR.notFound)) {
          this.#o.log.warn({ err, runId: b.runId }, 'hive5-core session lookup failed');
          continue;
        }
      }
      if (session && options.waitForReplayMs) {
        // let the subscription replay what happened while we were away before judging the state
        const until = Date.now() + options.waitForReplayMs;
        while (!b.finished && this.lastSeq < session.lastSeq && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
        if (b.finished) continue;
      }
      if (!this.finishFromSession(b.runId, session) && session) {
        // still running: re-ask approvals the daemon is waiting for (idempotent on the handler side)
        for (const a of session.pendingApprovals) b.handlers.approval(a);
      }
    }
  }

  async #onReconnect(daemonId: string): Promise<void> {
    if (daemonId !== this.#daemonId) {
      this.#o.log.warn({ previous: this.#daemonId, daemonId }, 'hive5-core daemon was replaced — resyncing sessions');
      this.#daemonId = daemonId;
    }
    await this.resync({ waitForReplayMs: 3000 }).catch((err) => this.#o.log.warn({ err }, 'hive5-core resync failed'));
  }

  /** Persist the cursor and per-run seqs. */
  async flush(): Promise<void> {
    const client = this.#client;
    const sub = this.#sub;
    if (client && sub && this.#daemonId && sub.lastSeq > this.#savedCursor) {
      const seq = sub.lastSeq;
      await setCoreCursor(this.#o.db, this.#daemonId, seq);
      this.#savedCursor = seq;
    }
    for (const b of this.#bindings.values()) {
      if (b.lastSeq > b.persistedSeq) {
        const seq = b.lastSeq;
        await setCoreLastSeq(this.#o.db, b.runId, seq);
        b.persistedSeq = seq;
      }
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#flushTimer) clearInterval(this.#flushTimer);
    this.#flushTimer = null;
    await this.flush().catch((err) => this.#o.log.warn({ err }, 'saving hive5-core cursor failed'));
    for (const b of this.#bindings.values()) if (b.interruptTimer) clearTimeout(b.interruptTimer);
    this.#bindings.clear();
    this.#sessionToRun.clear();
    const client = this.#client;
    this.#client = null;
    this.#sub = null;
    await client?.close();
  }
}
