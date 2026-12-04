import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  agentRunEventSchema,
  agentRunSandbox,
  contractIssues,
  DEVICE_PROVIDER_LOGIN_ERROR_CODES,
  DEVICE_PROVIDER_LOGIN_LIMITS,
  isDeviceProviderLoginUrl,
  RUNNER_FEATURES,
  RUNNER_JUDGE_ERROR_CODES,
  RUNNER_PROTOCOL_VERSION,
  RUNNER_RESUME_GRACE_MS,
  runnerClientMessageSchema,
  serverContractInfo,
  type ClaudeCliSession,
  type ClaudeCliTranscript,
  type DeviceReviewRequest,
  type DeviceIntegrationSettings,
  type DeviceSandboxStatus,
  type DeviceProviderLoginErrorCode,
  type DeviceProviderLoginProvider,
  type DeviceProviderReport,
  type ExternalWorkspaceSource,
  type Id,
  type LocalLiveMode,
  type LocalSession,
  type Runner,
  type RunnerClientMessage,
  type RunnerExecution,
  type RunnerFeature,
  type RunnerJob,
  type RunnerJudgeAnswer,
  type RunnerJudgeErrorCode,
  type RunnerOrphanHandler,
  type RunnerServerMessage,
  type RunnerSink,
  type TokenUsage,
} from '@hive/contracts';
import type { Logger } from '../../sdk.ts';

/** close codes of /ws/runner */
export const RUNNER_CLOSE = { unauthorized: 4401, replaced: 4409, revoked: 4403, shutdown: 1001 } as const;

const HEARTBEAT_MS = 30_000;
/** ack at least every N messages / after this long (HIVE5-CORE.md §10.4) */
const ACK_EVERY = 50;
const ACK_AFTER_MS = 1000;
/** messages kept for an offline device (steer / approval decisions / interrupts) */
const MAX_QUEUED = 200;

/** Features this server implements for protocol v2. */
export const SERVER_RUNNER_FEATURES: RunnerFeature[] = [
  'seq',
  'resume',
  'approvals',
  'steer',
  'attachments',
  'mcp',
  'local_sessions',
  'claude_sessions',
  'local_sessions_live',
  'repo_paths',
  'local_sessions_orca',
  // PLQ-555: jobs may carry `network` (the egress allowlist)
  'egress_proxy',
  'local_sessions_rex',
  'local_sessions_orca_live',
  'sandbox_settings',
  // PLQ-560: `network.mcpOrigins` (the server's MCP origin, also on private addresses)
  'egress_mcp',
  // PLQ-546 (D54): "Open in Orca" on a task and its result back as a comment
  'orca_handoff',
  // PLQ-571 (D60 f2): judge jobs (`judge.start`) on the payer's own device
  'judge',
  // PLQ-572 (D60 i1): result reviews of device runs (`run.snapshot`, `review.git`)
  'result_snapshots',
  // PLQ-576 (D60): the device reports its own provider logins (`device.providers`)
  'provider_status',
  // PLQ-589 (D64 f1 4a): the owner signs the device in to a provider from Hive5 (`provider.login.*`)
  'provider_login',
  // PLQ-617 (D67 c1): jobs carry the resume window; "End" sends `run.release`
  'resume_window',
  // PLQ-595 (D11): DM / group DM jobs carry `privateConversation`; their content goes with the window
  'private_retention',
];

/** how long a `local.read` waits for the device */
const LOCAL_READ_TIMEOUT_MS = 8000;
/** how long `claude.list` / `claude.read` wait (the device reads up to 200 session files) */
const CLAUDE_READ_TIMEOUT_MS = 20_000;
/** how long a `local.attach` waits for the device (it connects to herdr first) */
const LIVE_ATTACH_TIMEOUT_MS = 10_000;

/** what a live herdr view (PLQ-470) produces on the device */
export type LiveEvent =
  { t: 'output'; seq: number; dataBase64: string } | { t: 'resized'; cols: number; rows: number } | { t: 'rejected'; error: string; reason: string | null } | { t: 'detached'; reason: string };

/** the device opened the view */
export interface LiveOpened {
  flavor: 'core' | 'legacy';
  cols: number | null;
  rows: number | null;
  resizable: boolean;
}

interface LiveLink {
  deviceId: Id;
  onEvent: (e: LiveEvent) => void;
  pending: { resolve: (o: LiveOpened) => void; reject: (err: Error) => void; timer: NodeJS.Timeout } | null;
}

/** what a device last reported about one tool's sessions (memory only: it is live state) */
export interface DeviceLocalState {
  available: boolean;
  error: string | null;
  sessions: LocalSession[];
  updatedAt: string;
  /** the tool's version (Orca, PLQ-544) */
  version: string | null;
}

interface PendingRead {
  deviceId: Id;
  resolve: (text: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** a request of `orca.handoff` (PLQ-546) without its id */
export type OrcaHandoffAsk = DistributiveOmit<Extract<RunnerServerMessage, { t: 'orca.handoff' }>, 't' | 'requestId'>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

interface PendingHandoff {
  deviceId: Id;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** answers of `claude.list` / `claude.read` (PLQ-436) */
type ClaudeAnswer = { kind: 'list'; sessions: ClaudeCliSession[] } | { kind: 'read'; transcript: ClaudeCliTranscript };

/** a judge job waiting for the device (PLQ-571) */
interface PendingJudge {
  deviceId: Id;
  resolve: (answer: RunnerJudgeAnswer) => void;
  timer: NodeJS.Timeout;
  cleanup: () => void;
}

/** PLQ-589: a provider login on a device, driven by its owner (at most one per device) */
interface DeviceLogin {
  deviceId: Id;
  loginId: string;
  userId: Id;
  provider: DeviceProviderLoginProvider;
  /** `starting`: waiting for the URL; `waiting`: for the person's code; `completing`: for the CLI */
  state: 'starting' | 'waiting' | 'completing';
  /** the step being waited for */
  waiter: ((step: DeviceLoginStep) => void) | null;
  /** forgets the login after its lifetime (the device ends it itself, this is the server's bound) */
  expiry: NodeJS.Timeout;
}

/** one step of a device login: the URL (`start`), the outcome (`complete`), or why not */
export type DeviceLoginStep = { ok: true; url?: string; expiresAt?: string } | { ok: false; code: DeviceProviderLoginErrorCode; error: string };

/** what the server waits beyond the device's own bounds */
const LOGIN_GRACE_MS = 15_000;

/** what the server waits beyond the job's own timeout (the device answers `timeout` itself) */
const JUDGE_GRACE_MS = 5_000;

interface PendingClaude {
  deviceId: Id;
  kind: ClaudeAnswer['kind'];
  resolve: (answer: ClaudeAnswer) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Sink of a device run. Besides events and the final result it may answer tool approvals the
 * device asks for (protocol v2) and learn the last event seq (persisted for resume after a
 * server restart).
 */
export type DeviceRunSink = RunnerSink;

type DoneInput = Parameters<RunnerSink['done']>[0] & { usage?: TokenUsage | null };

interface Connection {
  deviceId: Id;
  socket: WebSocket;
  alive: boolean;
  /** negotiated protocol (1 until the device's hello says otherwise) */
  protocol: number;
  features: Set<string>;
  helloReceived: boolean;
  /** PLQ-554: the sandbox a run gets on the device (its hello); null = not reported */
  sandbox: DeviceSandboxStatus | null;
}

interface DeviceRun {
  runId: Id;
  deviceId: Id;
  sink: DeviceRunSink;
  /** highest event seq stored for the run (v2) */
  lastSeq: number;
  /** last seq we acked */
  ackedSeq: number;
  unacked: number;
  ackTimer: NodeJS.Timeout | null;
  /** device disconnected: the run fails when this fires */
  graceTimer: NodeJS.Timeout | null;
  /** messages for the device while it is offline */
  queue: RunnerServerMessage[];
  /** approvals the device is waiting for (requestId) */
  approvals: Set<string>;
  cancelled: boolean;
}

/** A run the hub does not know (server restarted): the agents module may adopt it. */
export type OrphanHandler = RunnerOrphanHandler;

/**
 * Live /ws/runner connections (one per device; a new connection replaces the old one) and the
 * `Runner` implementation for devices. Runs dispatched to a device are tracked by run id; only
 * the device a run was sent to may report its events.
 *
 * Protocol v2 (docs/HIVE5-CORE.md §10): per-run event seq with acks, reconnect with `activeRuns`
 * and `run.resume` (runs survive a disconnect for RUNNER_RESUME_GRACE_MS), tool approvals relayed
 * to the run's requester, `run.rejected`. Devices that say nothing about a protocol speak v1.
 */
export class RunnerHub {
  readonly #connections = new Map<Id, Connection>();
  readonly #runs = new Map<Id, DeviceRun>();
  /** device → tool → its last snapshot (PLQ-544: one per tool, a tool never replaces another's) */
  readonly #local = new Map<Id, Map<ExternalWorkspaceSource, DeviceLocalState>>();
  readonly #reads = new Map<string, PendingRead>();
  readonly #claude = new Map<string, PendingClaude>();
  readonly #handoffs = new Map<string, PendingHandoff>();
  readonly #judges = new Map<string, PendingJudge>();
  /** PLQ-589: the provider login running on a device (device id → login) */
  readonly #logins = new Map<Id, DeviceLogin>();
  /** PLQ-572: `review.git` requests waiting for their device */
  readonly #reviews = new Map<string, PendingHandoff>();
  /** live herdr views (attach id → device), PLQ-470 */
  readonly #live = new Map<string, LiveLink>();
  #readSeq = 0;
  readonly #log: Logger;
  readonly #onStatus: (deviceId: Id, online: boolean) => void;
  readonly #onLocalSessions: (deviceId: Id, source: ExternalWorkspaceSource) => void;
  readonly #onProviders: (deviceId: Id, reports: DeviceProviderReport[]) => void;
  readonly #graceMs: number;
  #orphanHandler: OrphanHandler | null = null;
  #heartbeat: NodeJS.Timeout | null = null;

  constructor(opts: {
    log: Logger;
    onStatus: (deviceId: Id, online: boolean) => void;
    onLocalSessions?: (deviceId: Id, source: ExternalWorkspaceSource) => void;
    /** PLQ-576 (feature `provider_status`): the device reported its own provider logins */
    onProviders?: (deviceId: Id, reports: DeviceProviderReport[]) => void;
    graceMs?: number;
  }) {
    this.#log = opts.log;
    this.#onStatus = opts.onStatus;
    this.#onLocalSessions = opts.onLocalSessions ?? (() => {});
    this.#onProviders = opts.onProviders ?? (() => {});
    this.#graceMs = opts.graceMs ?? RUNNER_RESUME_GRACE_MS;
    this.#heartbeat = setInterval(() => {
      for (const conn of this.#connections.values()) {
        if (!conn.alive) {
          conn.socket.terminate();
          continue;
        }
        conn.alive = false;
        try {
          conn.socket.ping();
        } catch {
          /* closing */
        }
      }
    }, HEARTBEAT_MS);
    this.#heartbeat.unref();
  }

  setOrphanHandler(handler: OrphanHandler | null): void {
    this.#orphanHandler = handler;
  }

  isOnline(deviceId: Id): boolean {
    return this.#connections.has(deviceId);
  }

  onlineIds(): Id[] {
    return [...this.#connections.keys()];
  }

  /** negotiated protocol of a connected device (null = offline) */
  protocolOf(deviceId: Id): number | null {
    return this.#connections.get(deviceId)?.protocol ?? null;
  }

  /** one tool's sessions the device reported last (null = nothing reported / offline) */
  localSessions(deviceId: Id, source: ExternalWorkspaceSource = 'herdr'): DeviceLocalState | null {
    return this.#local.get(deviceId)?.get(source) ?? null;
  }

  /** PLQ-554: the sandbox the connected device offers (its hello); null = offline or not reported */
  sandboxStatusOf(deviceId: Id): DeviceSandboxStatus | null {
    return this.#connections.get(deviceId)?.sandbox ?? null;
  }

  /** does the connected device understand `device.settings` / `local.*` */
  supportsLocalSessions(deviceId: Id): boolean {
    return this.#connections.get(deviceId)?.features.has('local_sessions') ?? false;
  }

  /**
   * push the device's opt-ins, every tool (no-op for offline devices and runners without the
   * feature). `herdr` repeats `integrations.herdr` for devices older than PLQ-543.
   */
  sendSettings(deviceId: Id, integrations: Required<DeviceIntegrationSettings>): boolean {
    const conn = this.#connections.get(deviceId);
    if (!conn || !conn.features.has('local_sessions')) return false;
    return this.#send(conn, { t: 'device.settings', herdr: integrations.herdr, integrations });
  }

  /** recent text of a local session, read on the device */
  readLocal(deviceId: Id, sessionId: string, lines?: number): Promise<string> {
    const conn = this.#connections.get(deviceId);
    if (!conn) return Promise.reject(new Error('The device is offline'));
    if (!conn.features.has('local_sessions')) return Promise.reject(new Error('The device has an older hive5-core version; update the app'));
    const requestId = `lr_${++this.#readSeq}`;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#reads.delete(requestId);
        reject(new Error('The device did not answer'));
      }, LOCAL_READ_TIMEOUT_MS);
      timer.unref?.();
      this.#reads.set(requestId, { deviceId, resolve, reject, timer });
      if (!this.#send(conn, { t: 'local.read', requestId, sessionId, ...(lines ? { lines } : {}) })) {
        clearTimeout(timer);
        this.#reads.delete(requestId);
        reject(new Error('Could not send the request to the device'));
      }
    });
  }

  /** the device reports its Orca sessions (`local_sessions_orca`, PLQ-544) */
  supportsOrca(deviceId: Id): boolean {
    const f = this.#connections.get(deviceId)?.features;
    return (f?.has('local_sessions') ?? false) && (f?.has('local_sessions_orca') ?? false);
  }

  /** the device hands tasks over to Orca (`orca_handoff`, PLQ-546) */
  supportsOrcaHandoff(deviceId: Id): boolean {
    return this.#connections.get(deviceId)?.features.has('orca_handoff') ?? false;
  }

  /**
   * Ask the device's Orca (`orca.handoff`, PLQ-546): its repositories and agents, a new worktree with
   * an agent, or the handed-off agent's state. The answer is the device's `result`, unchecked: the
   * caller validates it.
   */
  orcaHandoff(deviceId: Id, ask: OrcaHandoffAsk, timeoutMs: number): Promise<unknown> {
    const conn = this.#connections.get(deviceId);
    if (!conn) return Promise.reject(new Error('The device is offline'));
    if (!conn.features.has('orca_handoff')) return Promise.reject(new Error('The device has an older hive5-core version; update the Hive5 app'));
    const requestId = `oh_${++this.#readSeq}`;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#handoffs.delete(requestId);
        reject(new Error('The device did not answer'));
      }, timeoutMs);
      timer.unref?.();
      this.#handoffs.set(requestId, { deviceId, resolve, reject, timer });
      if (!this.#send(conn, { t: 'orca.handoff', requestId, ...ask } as RunnerServerMessage)) {
        clearTimeout(timer);
        this.#handoffs.delete(requestId);
        reject(new Error('Could not send the request to the device'));
      }
    });
  }

  /**
   * PLQ-572 (feature `result_snapshots`): a git operation of a result review on the device. The
   * answer is the device's `result`, unchecked: the runners service validates it per `op`.
   */
  reviewGit(deviceId: Id, request: DeviceReviewRequest, timeoutMs: number): Promise<unknown> {
    const conn = this.#connections.get(deviceId);
    if (!conn) return Promise.reject(new Error('The device is offline; the changes are on it. Start the Hive5 app on the device and try again.'));
    if (!conn.features.has('result_snapshots')) return Promise.reject(new Error('The device has an older Hive5 Core version without result reviews; update the Hive5 app.'));
    const requestId = `rg_${++this.#readSeq}`;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#reviews.delete(requestId);
        reject(new Error('The device did not answer'));
      }, timeoutMs);
      timer.unref?.();
      this.#reviews.set(requestId, { deviceId, resolve, reject, timer });
      if (!this.#send(conn, { t: 'review.git', requestId, ...request } as RunnerServerMessage)) {
        clearTimeout(timer);
        this.#reviews.delete(requestId);
        reject(new Error('Could not send the request to the device'));
      }
    });
  }

  /** the device reports its Rex sessions (`local_sessions_rex`, PLQ-547) */
  supportsRex(deviceId: Id): boolean {
    const f = this.#connections.get(deviceId)?.features;
    return (f?.has('local_sessions') ?? false) && (f?.has('local_sessions_rex') ?? false);
  }

  /** the device relays live views of, and typing into, Orca terminals (`local_sessions_orca_live`, PLQ-545) */
  supportsOrcaLive(deviceId: Id): boolean {
    const f = this.#connections.get(deviceId)?.features;
    return this.supportsLiveSessions(deviceId) && this.supportsOrca(deviceId) && (f?.has('local_sessions_orca_live') ?? false);
  }

  /** the device relays live herdr views and typing (`local.attach`, PLQ-470) */
  supportsLiveSessions(deviceId: Id): boolean {
    const f = this.#connections.get(deviceId)?.features;
    return (f?.has('local_sessions') ?? false) && (f?.has('local_sessions_live') ?? false);
  }

  /**
   * Open a live view of a herdr session or an Orca terminal (PLQ-545) on the device. Events arrive through `onEvent` until a
   * `detached` one (also when the device disconnects: `offline`).
   */
  openLive(deviceId: Id, attachId: string, req: { sessionId: string; mode: LocalLiveMode; cols: number; rows: number; keepSize?: boolean }, onEvent: (e: LiveEvent) => void): Promise<LiveOpened> {
    const conn = this.#connections.get(deviceId);
    if (!conn) return Promise.reject(new Error('The device is offline'));
    if (!this.supportsLiveSessions(deviceId)) return Promise.reject(new Error('The device has an older hive5-core version; update the Hive5 app'));
    return new Promise<LiveOpened>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#live.delete(attachId);
        this.#send(conn, { t: 'local.detach', attachId });
        reject(new Error('The device did not answer'));
      }, LIVE_ATTACH_TIMEOUT_MS);
      timer.unref?.();
      this.#live.set(attachId, { deviceId, onEvent, pending: { resolve, reject, timer } });
      if (!this.#send(conn, { t: 'local.attach', attachId, ...req })) {
        clearTimeout(timer);
        this.#live.delete(attachId);
        reject(new Error('Could not send the request to the device'));
      }
    });
  }

  /** typing / the view's size → the device (false = the view is gone) */
  sendLive(attachId: string, msg: { t: 'local.input'; data: string } | { t: 'local.resize'; cols: number; rows: number }): boolean {
    const link = this.#live.get(attachId);
    const conn = link ? this.#connections.get(link.deviceId) : undefined;
    if (!link || link.pending || !conn) return false;
    return this.#send(conn, { ...msg, attachId });
  }

  /** end a view (no `detached` event follows) */
  closeLive(attachId: string): void {
    const link = this.#live.get(attachId);
    if (!link) return;
    this.#live.delete(attachId);
    if (link.pending) {
      clearTimeout(link.pending.timer);
      link.pending.reject(new Error('The view was closed'));
    }
    const conn = this.#connections.get(link.deviceId);
    if (conn) this.#send(conn, { t: 'local.detach', attachId });
  }

  #onLive(conn: Connection, msg: Extract<RunnerClientMessage, { t: `local.${'attach.result' | 'output' | 'resized' | 'detached' | 'input.rejected'}` }>): void {
    const link = this.#live.get(msg.attachId);
    if (!link || link.deviceId !== conn.deviceId) return;
    switch (msg.t) {
      case 'local.attach.result': {
        const pending = link.pending;
        if (!pending) return;
        clearTimeout(pending.timer);
        link.pending = null;
        if (msg.error !== undefined || !msg.flavor) {
          this.#live.delete(msg.attachId);
          pending.reject(new Error(msg.error ?? 'The device did not open the view'));
        } else pending.resolve({ flavor: msg.flavor, cols: msg.cols ?? null, rows: msg.rows ?? null, resizable: msg.resizable ?? false });
        return;
      }
      case 'local.output':
        if (!link.pending) link.onEvent({ t: 'output', seq: msg.seq, dataBase64: msg.dataBase64 });
        return;
      case 'local.resized':
        link.onEvent({ t: 'resized', cols: msg.cols, rows: msg.rows });
        return;
      case 'local.input.rejected':
        link.onEvent({ t: 'rejected', error: msg.error, reason: msg.reason ?? null });
        return;
      case 'local.detached':
        this.#live.delete(msg.attachId);
        if (link.pending) {
          clearTimeout(link.pending.timer);
          link.pending.reject(new Error('The herdr session ended'));
        } else link.onEvent({ t: 'detached', reason: msg.reason });
        return;
    }
  }

  #dropLive(deviceId: Id): void {
    for (const [id, link] of [...this.#live]) {
      if (link.deviceId !== deviceId) continue;
      this.#live.delete(id);
      if (link.pending) {
        clearTimeout(link.pending.timer);
        link.pending.reject(new Error('The device disconnected'));
      } else link.onEvent({ t: 'detached', reason: 'offline' });
    }
  }

  /**
   * PLQ-571 (D60 f2, HIVE5-CORE §10.7): one tool-less model turn on the device (`judge.start`).
   * Never rejects: an offline / outdated device, a timeout or the device's refusal is an answer
   * with `ok: false`. The caller picks the device (the payer's own) and bounds the input.
   */
  judge(deviceId: Id, ask: Omit<Extract<RunnerServerMessage, { t: 'judge.start' }>, 't' | 'requestId'>, signal?: AbortSignal): Promise<RunnerJudgeAnswer> {
    const conn = this.#connections.get(deviceId);
    if (!conn) return Promise.resolve({ ok: false, code: 'offline', error: 'The device is offline' });
    if (!conn.features.has('judge')) return Promise.resolve({ ok: false, code: 'outdated', error: 'The device has an older hive5-core version; update the Hive5 app' });
    if (signal?.aborted) return Promise.resolve({ ok: false, code: 'cancelled', error: 'Cancelled' });
    const requestId = `jg_${++this.#readSeq}`;
    return new Promise<RunnerJudgeAnswer>((resolve) => {
      const settle = (answer: RunnerJudgeAnswer) => {
        const pending = this.#judges.get(requestId);
        if (!pending) return;
        this.#judges.delete(requestId);
        clearTimeout(pending.timer);
        pending.cleanup();
        resolve(answer);
      };
      const timer = setTimeout(() => settle({ ok: false, code: 'timeout', error: 'The device did not answer in time' }), ask.timeoutMs + JUDGE_GRACE_MS);
      timer.unref?.();
      const onAbort = () => settle({ ok: false, code: 'cancelled', error: 'Cancelled' });
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#judges.set(requestId, { deviceId, resolve: settle, timer, cleanup: () => signal?.removeEventListener('abort', onAbort) });
      if (!this.#send(conn, { t: 'judge.start', requestId, ...ask })) settle({ ok: false, code: 'offline', error: 'Could not send the job to the device' });
    });
  }

  /**
   * PLQ-589 (D64 f1 4a, HIVE5-CORE §10.10): start a provider login on the device. A login already
   * running there is cancelled first (one at a time). Resolves with the sign-in URL (checked: https,
   * the provider's own domain) or why there is none; never rejects. The URL is never logged.
   */
  loginStart(deviceId: Id, userId: Id, provider: DeviceProviderLoginProvider): Promise<{ ok: true; loginId: string; url: string; expiresAt: string } | Extract<DeviceLoginStep, { ok: false }>> {
    const conn = this.#connections.get(deviceId);
    if (!conn) return Promise.resolve({ ok: false, code: 'offline', error: 'The device is offline' });
    if (!conn.features.has('provider_login')) return Promise.resolve({ ok: false, code: 'outdated', error: 'The device has an older hive5-core version; update it' });
    const previous = this.#logins.get(deviceId);
    if (previous) {
      this.#send(conn, { t: 'provider.login.cancel', loginId: previous.loginId });
      this.#endLogin(previous, { ok: false, code: 'cancelled', error: 'A new login was started' });
    }
    const loginId = randomUUID();
    const expiry = setTimeout(() => {
      const login = this.#logins.get(deviceId);
      if (login?.loginId !== loginId) return;
      const c = this.#connections.get(deviceId);
      if (c) this.#send(c, { t: 'provider.login.cancel', loginId });
      this.#endLogin(login, { ok: false, code: 'expired', error: 'The login has expired. Start it again.' });
    }, DEVICE_PROVIDER_LOGIN_LIMITS.ttlMs + LOGIN_GRACE_MS);
    expiry.unref?.();
    const login: DeviceLogin = { deviceId, loginId, userId, provider, state: 'starting', waiter: null, expiry };
    this.#logins.set(deviceId, login);
    return this.#loginStep(login, DEVICE_PROVIDER_LOGIN_LIMITS.urlTimeoutMs + LOGIN_GRACE_MS, () => this.#send(conn, { t: 'provider.login.start', loginId, provider })).then((step) => {
      if (!step.ok) return step;
      if (!step.url || !isDeviceProviderLoginUrl(provider, step.url)) {
        this.#send(conn, { t: 'provider.login.cancel', loginId });
        this.#endLogin(login, { ok: false, code: 'failed', error: 'The device sent a sign-in link that is not a Claude page' });
        return { ok: false, code: 'failed', error: 'The device sent a sign-in link that is not a Claude page' };
      }
      return { ok: true, loginId, url: step.url, expiresAt: step.expiresAt ?? new Date(Date.now() + DEVICE_PROVIDER_LOGIN_LIMITS.ttlMs).toISOString() };
    });
  }

  /** PLQ-589: type the person's code into the device's login; resolves when the CLI confirmed it (or why not). */
  loginComplete(deviceId: Id, userId: Id, loginId: string, code: string): Promise<DeviceLoginStep> {
    const conn = this.#connections.get(deviceId);
    const login = this.#logins.get(deviceId);
    if (!conn) return Promise.resolve({ ok: false, code: 'offline', error: 'The device is offline' });
    if (!login || login.loginId !== loginId || login.userId !== userId || login.state !== 'waiting') {
      return Promise.resolve({ ok: false, code: 'not_waiting', error: 'This login has expired or was cancelled. Start it again.' });
    }
    login.state = 'completing';
    return this.#loginStep(login, DEVICE_PROVIDER_LOGIN_LIMITS.confirmTimeoutMs + LOGIN_GRACE_MS, () => this.#send(conn, { t: 'provider.login.complete', loginId, code }));
  }

  /** PLQ-589: stop the device's login; false when no such login runs. */
  loginCancel(deviceId: Id, userId: Id, loginId: string): boolean {
    const login = this.#logins.get(deviceId);
    if (!login || login.loginId !== loginId || login.userId !== userId) return false;
    const conn = this.#connections.get(deviceId);
    if (conn) this.#send(conn, { t: 'provider.login.cancel', loginId });
    this.#endLogin(login, { ok: false, code: 'cancelled', error: 'The login was cancelled.' });
    return true;
  }

  /** wait for the device's answer to one step (sent by `send`), bounded by `timeoutMs` */
  #loginStep(login: DeviceLogin, timeoutMs: number, send: () => boolean): Promise<DeviceLoginStep> {
    return new Promise<DeviceLoginStep>((resolve) => {
      const timer = setTimeout(() => {
        if (login.waiter !== settle) return;
        const c = this.#connections.get(login.deviceId);
        if (c) this.#send(c, { t: 'provider.login.cancel', loginId: login.loginId });
        this.#endLogin(login, { ok: false, code: 'timeout', error: 'The device did not answer in time. Try again.' });
      }, timeoutMs);
      timer.unref?.();
      const settle = (step: DeviceLoginStep) => {
        clearTimeout(timer);
        if (login.waiter === settle) login.waiter = null;
        resolve(step);
      };
      login.waiter = settle;
      if (!send()) this.#endLogin(login, { ok: false, code: 'offline', error: 'Could not reach the device' });
    });
  }

  /** the login is over: answer whoever waits and forget it */
  #endLogin(login: DeviceLogin, step: DeviceLoginStep): void {
    if (this.#logins.get(login.deviceId) === login) this.#logins.delete(login.deviceId);
    clearTimeout(login.expiry);
    const waiter = login.waiter;
    login.waiter = null;
    waiter?.(step);
  }

  #onLoginMessage(conn: Connection, msg: Extract<RunnerClientMessage, { t: 'provider.login.url' | 'provider.login.done' }>): void {
    const login = this.#logins.get(conn.deviceId);
    // only the device's own current login; a late answer for a replaced one is dropped
    if (!login || login.loginId !== msg.loginId || !conn.features.has('provider_login')) return;
    if (msg.t === 'provider.login.url') {
      if (login.state !== 'starting') return;
      login.state = 'waiting';
      const waiter = login.waiter;
      login.waiter = null;
      waiter?.({ ok: true, url: msg.url, expiresAt: msg.expiresAt });
      return;
    }
    if (msg.ok) {
      this.#endLogin(login, login.state === 'completing' ? { ok: true } : { ok: false, code: 'failed', error: 'The device ended the login unexpectedly' });
      return;
    }
    const code = (DEVICE_PROVIDER_LOGIN_ERROR_CODES as readonly string[]).includes(msg.code ?? '') ? (msg.code as DeviceProviderLoginErrorCode) : 'failed';
    this.#endLogin(login, { ok: false, code, error: msg.error ?? 'The login failed.' });
  }

  /** PLQ-436: the device's Claude Code CLI conversations (asked when the person opens the import) */
  async claudeSessions(deviceId: Id): Promise<ClaudeCliSession[]> {
    const answer = await this.#askClaude(deviceId, { kind: 'list' });
    return answer.kind === 'list' ? answer.sessions : [];
  }

  /** PLQ-436: the bounded transcript of one conversation (asked when the person imports it) */
  async claudeTranscript(deviceId: Id, sessionId: string): Promise<ClaudeCliTranscript> {
    const answer = await this.#askClaude(deviceId, { kind: 'read', sessionId });
    if (answer.kind !== 'read' || answer.transcript.session.id !== sessionId) throw new Error('The device returned a different conversation');
    return answer.transcript;
  }

  /** PLQ-617 (feature `resume_window`): "End": the ended run's window on the device ends now */
  releaseRun(deviceId: Id, runId: Id): boolean {
    const conn = this.#connections.get(deviceId);
    if (!conn || !conn.features.has('resume_window')) return false;
    return this.#send(conn, { t: 'run.release', runId });
  }

  /** PLQ-455: a feature the connected device announced in its hello */
  supportsFeature(deviceId: Id, feature: string): boolean {
    return this.#connections.get(deviceId)?.features.has(feature) ?? false;
  }

  supportsClaudeSessions(deviceId: Id): boolean {
    return this.#connections.get(deviceId)?.features.has('claude_sessions') ?? false;
  }

  #askClaude(deviceId: Id, ask: { kind: 'list' } | { kind: 'read'; sessionId: string }): Promise<ClaudeAnswer> {
    const conn = this.#connections.get(deviceId);
    if (!conn) return Promise.reject(new Error('The device is offline; start the Hive5 app on it'));
    if (!conn.features.has('claude_sessions')) return Promise.reject(new Error('The device has an older hive5-core version; update the app'));
    const requestId = `cc_${++this.#readSeq}`;
    return new Promise<ClaudeAnswer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#claude.delete(requestId);
        reject(new Error('The device did not answer'));
      }, CLAUDE_READ_TIMEOUT_MS);
      timer.unref?.();
      this.#claude.set(requestId, { deviceId, kind: ask.kind, resolve, reject, timer });
      const msg: RunnerServerMessage = ask.kind === 'list' ? { t: 'claude.list', requestId } : { t: 'claude.read', requestId, sessionId: ask.sessionId };
      if (!this.#send(conn, msg)) {
        clearTimeout(timer);
        this.#claude.delete(requestId);
        reject(new Error('Could not send the request to the device'));
      }
    });
  }

  #settleClaude(conn: Connection, requestId: string, kind: ClaudeAnswer['kind'], error: string | undefined, answer: ClaudeAnswer | null): void {
    const pending = this.#claude.get(requestId);
    if (!pending || pending.deviceId !== conn.deviceId || pending.kind !== kind) return;
    this.#claude.delete(requestId);
    clearTimeout(pending.timer);
    if (error !== undefined || !answer) pending.reject(new Error(error ?? 'The device returned no conversations'));
    else pending.resolve(answer);
  }

  activeRunIds(deviceId?: Id): Id[] {
    return [...this.#runs.values()].filter((r) => !deviceId || r.deviceId === deviceId).map((r) => r.runId);
  }

  /** Attach an authenticated socket of a device. */
  attach(deviceId: Id, socket: WebSocket, onHello: (msg: Extract<RunnerClientMessage, { t: 'hello' }>) => void): void {
    const previous = this.#connections.get(deviceId);
    if (previous) {
      previous.socket.close(RUNNER_CLOSE.replaced, 'replaced by a new connection');
      // live views belonged to the old connection's runner session
      this.#dropLive(deviceId);
      // so did a provider login (the device stops it with that connection, PLQ-589)
      const login = this.#logins.get(deviceId);
      if (login) this.#endLogin(login, { ok: false, code: 'offline', error: 'The device reconnected; start the login again' });
    }
    const conn: Connection = { deviceId, socket, alive: true, protocol: 1, features: new Set(), helloReceived: false, sandbox: null };
    this.#connections.set(deviceId, conn);
    socket.on('pong', () => (conn.alive = true));
    socket.on('message', (raw) => {
      conn.alive = true;
      void this.#onMessage(conn, raw.toString(), onHello).catch((err: unknown) => this.#log.error({ err, deviceId }, 'runner message failed'));
    });
    socket.on('close', () => this.#onClose(conn));
    socket.on('error', (err) => this.#log.debug({ err, deviceId }, 'runner socket error'));
    this.#send(conn, { t: 'hello', deviceId, protocol: RUNNER_PROTOCOL_VERSION, features: SERVER_RUNNER_FEATURES, ...serverContractInfo() });
    if (!previous) this.#onStatus(deviceId, true);
  }

  /** Close the device's connection (revoked). */
  disconnect(deviceId: Id, code: number = RUNNER_CLOSE.revoked, reason = 'revoked'): void {
    this.#connections.get(deviceId)?.socket.close(code, reason);
  }

  async #onMessage(conn: Connection, raw: string, onHello: (msg: Extract<RunnerClientMessage, { t: 'hello' }>) => void): Promise<void> {
    let msg: RunnerClientMessage;
    try {
      msg = runnerClientMessageSchema.parse(JSON.parse(raw));
    } catch {
      this.#send(conn, { t: 'error', code: 'bad_message', message: 'Invalid runner message' });
      return;
    }
    switch (msg.t) {
      case 'hello':
        conn.helloReceived = true;
        conn.protocol = Math.max(1, Math.min(RUNNER_PROTOCOL_VERSION, msg.protocol ?? 1));
        conn.features = new Set((msg.features ?? []).filter((f) => (RUNNER_FEATURES as readonly string[]).includes(f)));
        conn.sandbox = msg.sandbox ? { kind: msg.sandbox.kind, reason: msg.sandbox.reason ?? null } : null;
        onHello(msg);
        if (conn.protocol >= 2) await this.#resumeAfterHello(conn, msg.activeRuns ?? []);
        return;
      case 'ping':
        this.#send(conn, { t: 'pong', ...(msg.id ? { id: msg.id } : {}) });
        return;
      case 'run.accepted': {
        // PLQ-554: what the run's session got on the device (shown on the run page)
        const run = this.#runs.get(msg.runId);
        const sandbox = agentRunSandbox(msg.sandbox);
        if (run && run.deviceId === conn.deviceId && sandbox) run.sink.isolation?.({ sandbox });
        return;
      }
      case 'local.sessions': {
        if (!conn.features.has('local_sessions')) return;
        if (msg.source === 'orca' && !conn.features.has('local_sessions_orca')) return;
        if (msg.source === 'rex' && !conn.features.has('local_sessions_rex')) return;
        // a snapshot names its tool, and every session in it must belong to that tool
        const sessions = msg.sessions.filter((s) => s.source === msg.source);
        let tools = this.#local.get(conn.deviceId);
        if (!tools) this.#local.set(conn.deviceId, (tools = new Map()));
        const prev = tools.get(msg.source);
        const next: DeviceLocalState = { available: msg.available, error: msg.error ?? null, sessions, updatedAt: new Date().toISOString(), version: msg.version ?? null };
        tools.set(msg.source, next);
        if (!prev || JSON.stringify({ ...prev, updatedAt: '' }) !== JSON.stringify({ ...next, updatedAt: '' })) this.#onLocalSessions(conn.deviceId, msg.source);
        return;
      }
      case 'local.read.result': {
        const pending = this.#reads.get(msg.requestId);
        if (!pending || pending.deviceId !== conn.deviceId) return;
        this.#reads.delete(msg.requestId);
        clearTimeout(pending.timer);
        if (msg.error !== undefined || msg.text === undefined) pending.reject(new Error(msg.error ?? 'The device returned no content'));
        else pending.resolve(msg.text);
        return;
      }
      case 'local.attach.result':
      case 'local.output':
      case 'local.resized':
      case 'local.detached':
      case 'local.input.rejected':
        if (conn.features.has('local_sessions_live')) this.#onLive(conn, msg);
        return;
      case 'orca.handoff.result': {
        const pending = this.#handoffs.get(msg.requestId);
        if (!pending || pending.deviceId !== conn.deviceId) return;
        this.#handoffs.delete(msg.requestId);
        clearTimeout(pending.timer);
        if (msg.error !== undefined || msg.result === undefined) pending.reject(new Error(msg.error ?? 'The device returned no answer'));
        else pending.resolve(msg.result);
        return;
      }
      case 'review.git.result': {
        const pending = this.#reviews.get(msg.requestId);
        if (!pending || pending.deviceId !== conn.deviceId) return;
        this.#reviews.delete(msg.requestId);
        clearTimeout(pending.timer);
        if (msg.error !== undefined || msg.result === undefined) pending.reject(new Error(msg.error ?? 'The device returned no answer'));
        else pending.resolve(msg.result);
        return;
      }
      case 'device.providers': {
        // PLQ-576 (D60): untrusted; it only tells whether the owner can run on this device
        if (!conn.features.has('provider_status')) return;
        this.#onProviders(conn.deviceId, msg.providers);
        return;
      }
      case 'run.snapshot': {
        // PLQ-572: only for a run of this device, and only when both sides negotiated the feature
        const run = this.#own(conn, msg.runId);
        if (!run || !conn.features.has('result_snapshots')) return;
        run.sink.snapshot?.({ cwd: msg.cwd, commit: msg.commit, head: msg.head, branch: msg.branch ?? null });
        return;
      }
      case 'claude.list.result':
        this.#settleClaude(conn, msg.requestId, 'list', msg.error, msg.sessions ? { kind: 'list', sessions: msg.sessions } : null);
        return;
      case 'claude.read.result':
        this.#settleClaude(conn, msg.requestId, 'read', msg.error, msg.transcript ? { kind: 'read', transcript: msg.transcript } : null);
        return;
      case 'judge.result': {
        const pending = this.#judges.get(msg.requestId);
        if (!pending || pending.deviceId !== conn.deviceId) return;
        if (msg.text !== undefined && msg.code === undefined && msg.error === undefined) pending.resolve({ ok: true, text: msg.text, model: msg.model ?? null });
        else pending.resolve({ ok: false, code: judgeCode(msg.code), error: msg.error ?? 'The device returned no answer' });
        return;
      }
      case 'provider.login.url':
      case 'provider.login.done':
        this.#onLoginMessage(conn, msg);
        return;
      case 'run.rejected': {
        const run = this.#own(conn, msg.runId);
        if (!run) return;
        this.#end(run);
        run.sink.done({ status: 'failed', result: null, error: rejectionMessage(msg.code, msg.message) });
        return;
      }
      case 'run.event': {
        const run = this.#own(conn, msg.runId);
        if (!run || !this.#fresh(conn, run, msg.seq)) return;
        const parsed = agentRunEventSchema.safeParse(msg.event);
        if (!parsed.success) {
          // PLQ-515: a remote runner is untrusted: drop the event (its seq stays acked, so it is not resent)
          this.#log.warn({ deviceId: conn.deviceId, runId: run.runId, eventType: msg.event.type, issues: contractIssues(parsed.error) }, 'dropped an invalid run event from a runner');
          return;
        }
        const event = parsed.data;
        if (event.type !== 'done' && event.type !== 'status') run.sink.event(event);
        return;
      }
      case 'run.approval.request': {
        const run = this.#own(conn, msg.runId);
        if (!run || !this.#fresh(conn, run, msg.seq)) return;
        this.#approval(run, msg);
        return;
      }
      case 'run.done': {
        const run = this.#own(conn, msg.runId);
        if (!run) return;
        if (msg.seq !== undefined && msg.seq <= run.lastSeq) {
          this.#send(conn, { t: 'run.ack', runId: run.runId, seq: run.lastSeq });
          return;
        }
        if (msg.seq !== undefined) {
          run.lastSeq = msg.seq;
          run.sink.progress?.(msg.seq);
          this.#send(conn, { t: 'run.ack', runId: run.runId, seq: msg.seq });
        }
        this.#end(run);
        const done: DoneInput = {
          status: msg.status,
          result: msg.result,
          error: msg.error,
          providerSessionId: msg.providerSessionId ?? null,
          ...(msg.usage ? { usage: msg.usage } : {}),
          ...(msg.reason === 'restart' ? { interrupted: 'restart' as const } : {}),
        };
        run.sink.done(done);
        return;
      }
    }
  }

  /** run of this device (others may not report for it) */
  #own(conn: Connection, runId: Id): DeviceRun | null {
    const run = this.#runs.get(runId);
    return run && run.deviceId === conn.deviceId ? run : null;
  }

  /** v2 dedupe + ack bookkeeping; v1 messages (no seq) are always fresh */
  #fresh(conn: Connection, run: DeviceRun, seq: number | undefined): boolean {
    if (seq === undefined) return true;
    if (seq <= run.lastSeq) return false;
    run.lastSeq = seq;
    run.sink.progress?.(seq);
    run.unacked += 1;
    if (run.unacked >= ACK_EVERY) this.#ack(conn, run);
    else if (!run.ackTimer) {
      run.ackTimer = setTimeout(() => {
        run.ackTimer = null;
        const c = this.#connections.get(run.deviceId);
        if (c) this.#ack(c, run);
      }, ACK_AFTER_MS);
      run.ackTimer.unref?.();
    }
    return true;
  }

  #ack(conn: Connection, run: DeviceRun): void {
    if (run.ackTimer) clearTimeout(run.ackTimer);
    run.ackTimer = null;
    run.unacked = 0;
    if (run.lastSeq > run.ackedSeq && this.#send(conn, { t: 'run.ack', runId: run.runId, seq: run.lastSeq })) run.ackedSeq = run.lastSeq;
  }

  #approval(run: DeviceRun, msg: Extract<RunnerClientMessage, { t: 'run.approval.request' }>): void {
    if (run.approvals.has(msg.requestId)) return;
    run.approvals.add(msg.requestId);
    const decide = (decision: 'allow' | 'deny', message: string | null) => {
      run.approvals.delete(msg.requestId);
      this.#toDevice(run, { t: 'run.approval.decision', runId: run.runId, requestId: msg.requestId, decision, ...(message ? { message } : {}) });
    };
    if (!run.sink.approval) {
      decide('deny', 'This run does not support approvals; change the agent permission mode.');
      return;
    }
    void run.sink
      .approval({ requestId: msg.requestId, tool: msg.tool, input: msg.input, title: msg.title, ...(msg.detail ? { detail: msg.detail } : {}) })
      .then((d) => {
        if (this.#runs.get(run.runId) === run) decide(d.decision, d.message);
      })
      .catch((err: unknown) => {
        this.#log.warn({ err, runId: run.runId }, 'device approval failed');
        if (this.#runs.get(run.runId) === run) decide('deny', 'Could not get a decision');
      });
  }

  /** v2 hello after (re)connect: resume what both sides still have, abandon the rest. */
  async #resumeAfterHello(conn: Connection, activeRuns: { runId: Id; lastSeq: number; finished: boolean }[]): Promise<void> {
    const listed = new Set<Id>();
    for (const ar of activeRuns) {
      listed.add(ar.runId);
      let run = this.#runs.get(ar.runId);
      if (run && run.deviceId !== conn.deviceId) {
        this.#send(conn, { t: 'run.resume', runId: ar.runId, action: 'abandon', lastSeq: 0 });
        continue;
      }
      if (!run && this.#orphanHandler) {
        const adopted = await this.#orphanHandler({ deviceId: conn.deviceId, runId: ar.runId, lastSeq: ar.lastSeq, finished: ar.finished }).catch((err: unknown) => {
          this.#log.warn({ err, runId: ar.runId }, 'adopting device run failed');
          return null;
        });
        if (adopted) {
          run = this.#track(ar.runId, conn.deviceId, adopted.sink, adopted.lastSeq);
          adopted.attach(this.#execution(run));
          for (const a of adopted.approvals ?? []) this.#approval(run, { t: 'run.approval.request', runId: ar.runId, ...a });
        }
      }
      if (!run || run.cancelled) {
        this.#send(conn, { t: 'run.resume', runId: ar.runId, action: 'abandon', lastSeq: run?.lastSeq ?? 0 });
        if (run) {
          this.#end(run);
          run.sink.done({ status: 'cancelled', result: null, error: 'Anulowano' });
        }
        continue;
      }
      if (run.graceTimer) clearTimeout(run.graceTimer);
      run.graceTimer = null;
      this.#send(conn, { t: 'run.resume', runId: run.runId, action: 'resume', lastSeq: run.lastSeq });
      const queued = run.queue.splice(0);
      for (const m of queued) this.#send(conn, m);
    }
    // runs we wait for that the device no longer has
    for (const run of [...this.#runs.values()]) {
      if (run.deviceId !== conn.deviceId || listed.has(run.runId) || !run.graceTimer) continue;
      this.#end(run);
      run.sink.done({ status: 'failed', result: null, error: 'The device lost the run (e.g. the app was closed); start it again.' });
    }
  }

  #onClose(conn: Connection): void {
    if (this.#connections.get(conn.deviceId) !== conn) return; // replaced
    this.#connections.delete(conn.deviceId);
    for (const run of [...this.#runs.values()]) {
      if (run.deviceId !== conn.deviceId) continue;
      if (run.ackTimer) clearTimeout(run.ackTimer);
      run.ackTimer = null;
      if (conn.protocol < 2) {
        this.#end(run);
        run.sink.done({ status: 'failed', result: null, error: 'The device disconnected during the run; start it again or move it to the server.' });
        continue;
      }
      // v2: the device keeps running and buffering; it may come back within the grace period
      run.graceTimer ??= setTimeout(() => {
        if (this.#runs.get(run.runId) !== run) return;
        this.#end(run);
        run.sink.done({ status: 'failed', result: null, error: 'The device did not come back online within 2 minutes; start the run again or move it to the server.' });
      }, this.#graceMs);
      run.graceTimer.unref?.();
    }
    for (const [id, pending] of [...this.#reads]) {
      if (pending.deviceId !== conn.deviceId) continue;
      this.#reads.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new Error('The device disconnected'));
    }
    for (const [id, pending] of [...this.#handoffs]) {
      if (pending.deviceId !== conn.deviceId) continue;
      this.#handoffs.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new Error('The device disconnected'));
    }
    for (const pending of [...this.#judges.values()]) {
      if (pending.deviceId === conn.deviceId) pending.resolve({ ok: false, code: 'offline', error: 'The device disconnected' });
    }
    // the device stops its login with the connection (PLQ-589)
    const login = this.#logins.get(conn.deviceId);
    if (login) this.#endLogin(login, { ok: false, code: 'offline', error: 'The device disconnected' });
    for (const [id, pending] of [...this.#reviews]) {
      if (pending.deviceId !== conn.deviceId) continue;
      this.#reviews.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new Error('The device disconnected'));
    }
    for (const [id, pending] of [...this.#claude]) {
      if (pending.deviceId !== conn.deviceId) continue;
      this.#claude.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new Error('The device disconnected'));
    }
    this.#dropLive(conn.deviceId);
    const tools = this.#local.get(conn.deviceId);
    this.#local.delete(conn.deviceId);
    for (const source of tools?.keys() ?? []) this.#onLocalSessions(conn.deviceId, source);
    this.#onStatus(conn.deviceId, false);
  }

  #track(runId: Id, deviceId: Id, sink: DeviceRunSink, lastSeq = 0): DeviceRun {
    const run: DeviceRun = { runId, deviceId, sink, lastSeq, ackedSeq: lastSeq, unacked: 0, ackTimer: null, graceTimer: null, queue: [], approvals: new Set(), cancelled: false };
    this.#runs.set(runId, run);
    return run;
  }

  #end(run: DeviceRun): void {
    if (run.ackTimer) clearTimeout(run.ackTimer);
    if (run.graceTimer) clearTimeout(run.graceTimer);
    run.ackTimer = null;
    run.graceTimer = null;
    if (this.#runs.get(run.runId) === run) this.#runs.delete(run.runId);
  }

  /** send now, or (v2, device away) keep for the resume */
  #toDevice(run: DeviceRun, message: RunnerServerMessage): boolean {
    const conn = this.#connections.get(run.deviceId);
    if (conn && this.#send(conn, message)) return true;
    if (run.queue.length < MAX_QUEUED) run.queue.push(message);
    return false;
  }

  #send(conn: Connection, message: RunnerServerMessage): boolean {
    if (conn.socket.readyState !== conn.socket.OPEN) return false;
    conn.socket.send(JSON.stringify(message));
    return true;
  }

  #execution(run: DeviceRun): RunnerExecution {
    return {
      steer: async (text) => {
        const conn = this.#connections.get(run.deviceId);
        if (!conn && !run.graceTimer) throw new Error('The device is offline');
        this.#toDevice(run, { t: 'run.steer', runId: run.runId, text });
      },
      interrupt: async (reason) => {
        run.cancelled = true;
        this.#toDevice(run, { t: 'run.interrupt', runId: run.runId, ...(reason ? { reason } : {}) });
      },
    };
  }

  /** `Runner` for one device. */
  runnerFor(deviceId: Id): Runner {
    return {
      id: `device:${deviceId}`,
      kind: 'device',
      isAvailable: () => this.isOnline(deviceId),
      start: async (job: RunnerJob, sink: RunnerSink): Promise<RunnerExecution> => {
        const conn = this.#connections.get(deviceId);
        if (!conn) throw new Error('The device is offline');
        const run = this.#track(job.runId, deviceId, sink as DeviceRunSink);
        // v1 runners only understand the v1 job fields; extra fields are ignored by them
        if (!this.#send(conn, { t: 'run.start', job })) {
          this.#end(run);
          throw new Error('Could not send the job to the device');
        }
        return this.#execution(run);
      },
    };
  }

  close(): void {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    for (const pending of this.#reads.values()) clearTimeout(pending.timer);
    this.#reads.clear();
    for (const pending of [...this.#judges.values()]) pending.resolve({ ok: false, code: 'offline', error: 'The server is shutting down' });
    for (const login of [...this.#logins.values()]) this.#endLogin(login, { ok: false, code: 'offline', error: 'The server is shutting down' });
    for (const link of this.#live.values()) if (link.pending) clearTimeout(link.pending.timer);
    this.#live.clear();
    for (const run of this.#runs.values()) {
      if (run.ackTimer) clearTimeout(run.ackTimer);
      if (run.graceTimer) clearTimeout(run.graceTimer);
    }
    for (const conn of this.#connections.values()) conn.socket.close(RUNNER_CLOSE.shutdown, 'server shutdown');
    this.#connections.clear();
  }
}

/** `judge.result.code` → the hub's code (an unknown one from a newer device counts as `failed`) */
function judgeCode(code: string | undefined): Extract<RunnerJudgeAnswer, { ok: false }>['code'] {
  return (RUNNER_JUDGE_ERROR_CODES as readonly string[]).includes(code ?? '') ? (code as RunnerJudgeErrorCode) : 'failed';
}

/** Polish message for a rejected job. */
export function rejectionMessage(code: Extract<RunnerClientMessage, { t: 'run.rejected' }>['code'], message: string): string {
  switch (code) {
    case 'no_project_mapping':
      return message || 'The device has no local path for this project; set it in the Hive5 app (Settings → Devices → Projects).';
    case 'busy':
      return `The device is busy with other runs${message ? `: ${message}` : ''}; try later or move the run to the server.`;
    case 'unsupported':
      return message || 'The device does not support this run (e.g. a provider other than Claude).';
    case 'duplicate':
      return message || 'The device already ran this run.';
    case 'invalid_job':
      return message || 'The device refused the job as invalid.';
    default:
      return message || 'The device could not start the run.';
  }
}
