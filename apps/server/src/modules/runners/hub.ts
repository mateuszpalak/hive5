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

export const RUNNER_CLOSE = { unauthorized: 4401, replaced: 4409, revoked: 4403, shutdown: 1001 } as const;

const HEARTBEAT_MS = 30_000;
const ACK_EVERY = 50;
const ACK_AFTER_MS = 1000;
const MAX_QUEUED = 200;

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
  'egress_proxy',
  'local_sessions_rex',
  'local_sessions_orca_live',
  'sandbox_settings',
  'egress_mcp',
  'orca_handoff',
  'judge',
  'result_snapshots',
  'provider_status',
  'provider_login',
  'resume_window',
  'private_retention',
];

const LOCAL_READ_TIMEOUT_MS = 8000;
const CLAUDE_READ_TIMEOUT_MS = 20_000;
const LIVE_ATTACH_TIMEOUT_MS = 10_000;

export type LiveEvent =
  { t: 'output'; seq: number; dataBase64: string } | { t: 'resized'; cols: number; rows: number } | { t: 'rejected'; error: string; reason: string | null } | { t: 'detached'; reason: string };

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

export interface DeviceLocalState {
  available: boolean;
  error: string | null;
  sessions: LocalSession[];
  updatedAt: string;
  version: string | null;
}

interface PendingAnswer<T> {
  deviceId: Id;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

type PendingRead = PendingAnswer<string>;

export type OrcaHandoffAsk = DistributiveOmit<Extract<RunnerServerMessage, { t: 'orca.handoff' }>, 't' | 'requestId'>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type PendingHandoff = PendingAnswer<unknown>;

type ClaudeAnswer = { kind: 'list'; sessions: ClaudeCliSession[] } | { kind: 'read'; transcript: ClaudeCliTranscript };

interface PendingJudge {
  deviceId: Id;
  resolve: (answer: RunnerJudgeAnswer) => void;
  timer: NodeJS.Timeout;
  cleanup: () => void;
}

interface DeviceLogin {
  deviceId: Id;
  loginId: string;
  userId: Id;
  provider: DeviceProviderLoginProvider;
  state: 'starting' | 'waiting' | 'completing';
  waiter: ((step: DeviceLoginStep) => void) | null;
  expiry: NodeJS.Timeout;
}

export type DeviceLoginStep = { ok: true; url?: string; expiresAt?: string } | { ok: false; code: DeviceProviderLoginErrorCode; error: string };

const LOGIN_GRACE_MS = 15_000;

const JUDGE_GRACE_MS = 5_000;

interface PendingClaude {
  deviceId: Id;
  kind: ClaudeAnswer['kind'];
  resolve: (answer: ClaudeAnswer) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export type DeviceRunSink = RunnerSink;

type DoneInput = Parameters<RunnerSink['done']>[0] & { usage?: TokenUsage | null };

interface Connection {
  deviceId: Id;
  socket: WebSocket;
  alive: boolean;
  protocol: number;
  features: Set<string>;
  helloReceived: boolean;
  sandbox: DeviceSandboxStatus | null;
  onHello: (msg: Extract<RunnerClientMessage, { t: 'hello' }>) => void;
}

type MessageHandler<M extends RunnerClientMessage> = (conn: Connection, msg: M) => void | Promise<void>;
type MessageHandlers = { [K in RunnerClientMessage['t']]: MessageHandler<Extract<RunnerClientMessage, { t: K }>> };

interface DeviceRun {
  runId: Id;
  deviceId: Id;
  sink: DeviceRunSink;
  lastSeq: number;
  ackedSeq: number;
  unacked: number;
  ackTimer: NodeJS.Timeout | null;
  graceTimer: NodeJS.Timeout | null;
  queue: RunnerServerMessage[];
  approvals: Set<string>;
  cancelled: boolean;
}

export type OrphanHandler = RunnerOrphanHandler;

export class RunnerHub {
  readonly #connections = new Map<Id, Connection>();
  readonly #runs = new Map<Id, DeviceRun>();
  readonly #local = new Map<Id, Map<ExternalWorkspaceSource, DeviceLocalState>>();
  readonly #reads = new Map<string, PendingRead>();
  readonly #claude = new Map<string, PendingClaude>();
  readonly #handoffs = new Map<string, PendingHandoff>();
  readonly #judges = new Map<string, PendingJudge>();
  readonly #logins = new Map<Id, DeviceLogin>();
  readonly #reviews = new Map<string, PendingHandoff>();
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
        } catch {}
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

  protocolOf(deviceId: Id): number | null {
    return this.#connections.get(deviceId)?.protocol ?? null;
  }

  localSessions(deviceId: Id, source: ExternalWorkspaceSource = 'herdr'): DeviceLocalState | null {
    return this.#local.get(deviceId)?.get(source) ?? null;
  }

  sandboxStatusOf(deviceId: Id): DeviceSandboxStatus | null {
    return this.#connections.get(deviceId)?.sandbox ?? null;
  }

  supportsLocalSessions(deviceId: Id): boolean {
    return this.#connections.get(deviceId)?.features.has('local_sessions') ?? false;
  }

  sendSettings(deviceId: Id, integrations: Required<DeviceIntegrationSettings>): boolean {
    const conn = this.#connections.get(deviceId);
    if (!conn || !conn.features.has('local_sessions')) return false;
    return this.#send(conn, { t: 'device.settings', herdr: integrations.herdr, integrations });
  }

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

  supportsOrca(deviceId: Id): boolean {
    const f = this.#connections.get(deviceId)?.features;
    return (f?.has('local_sessions') ?? false) && (f?.has('local_sessions_orca') ?? false);
  }

  supportsOrcaHandoff(deviceId: Id): boolean {
    return this.#connections.get(deviceId)?.features.has('orca_handoff') ?? false;
  }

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

  supportsRex(deviceId: Id): boolean {
    const f = this.#connections.get(deviceId)?.features;
    return (f?.has('local_sessions') ?? false) && (f?.has('local_sessions_rex') ?? false);
  }

  supportsOrcaLive(deviceId: Id): boolean {
    const f = this.#connections.get(deviceId)?.features;
    return this.supportsLiveSessions(deviceId) && this.supportsOrca(deviceId) && (f?.has('local_sessions_orca_live') ?? false);
  }

  supportsLiveSessions(deviceId: Id): boolean {
    const f = this.#connections.get(deviceId)?.features;
    return (f?.has('local_sessions') ?? false) && (f?.has('local_sessions_live') ?? false);
  }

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

  sendLive(attachId: string, msg: { t: 'local.input'; data: string } | { t: 'local.resize'; cols: number; rows: number }): boolean {
    const link = this.#live.get(attachId);
    const conn = link ? this.#connections.get(link.deviceId) : undefined;
    if (!link || link.pending || !conn) return false;
    return this.#send(conn, { ...msg, attachId });
  }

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
    if (!conn.features.has('local_sessions_live')) return;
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

  loginCancel(deviceId: Id, userId: Id, loginId: string): boolean {
    const login = this.#logins.get(deviceId);
    if (!login || login.loginId !== loginId || login.userId !== userId) return false;
    const conn = this.#connections.get(deviceId);
    if (conn) this.#send(conn, { t: 'provider.login.cancel', loginId });
    this.#endLogin(login, { ok: false, code: 'cancelled', error: 'The login was cancelled.' });
    return true;
  }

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

  #endLogin(login: DeviceLogin, step: DeviceLoginStep): void {
    if (this.#logins.get(login.deviceId) === login) this.#logins.delete(login.deviceId);
    clearTimeout(login.expiry);
    const waiter = login.waiter;
    login.waiter = null;
    waiter?.(step);
  }

  #onLoginMessage(conn: Connection, msg: Extract<RunnerClientMessage, { t: 'provider.login.url' | 'provider.login.done' }>): void {
    const login = this.#logins.get(conn.deviceId);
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

  async claudeSessions(deviceId: Id): Promise<ClaudeCliSession[]> {
    const answer = await this.#askClaude(deviceId, { kind: 'list' });
    return answer.kind === 'list' ? answer.sessions : [];
  }

  async claudeTranscript(deviceId: Id, sessionId: string): Promise<ClaudeCliTranscript> {
    const answer = await this.#askClaude(deviceId, { kind: 'read', sessionId });
    if (answer.kind !== 'read' || answer.transcript.session.id !== sessionId) throw new Error('The device returned a different conversation');
    return answer.transcript;
  }

  releaseRun(deviceId: Id, runId: Id): boolean {
    const conn = this.#connections.get(deviceId);
    if (!conn || !conn.features.has('resume_window')) return false;
    return this.#send(conn, { t: 'run.release', runId });
  }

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

  attach(deviceId: Id, socket: WebSocket, onHello: (msg: Extract<RunnerClientMessage, { t: 'hello' }>) => void): void {
    const previous = this.#connections.get(deviceId);
    if (previous) {
      previous.socket.close(RUNNER_CLOSE.replaced, 'replaced by a new connection');
      this.#dropLive(deviceId);
      const login = this.#logins.get(deviceId);
      if (login) this.#endLogin(login, { ok: false, code: 'offline', error: 'The device reconnected; start the login again' });
    }
    const conn: Connection = { deviceId, socket, alive: true, protocol: 1, features: new Set(), helloReceived: false, sandbox: null, onHello };
    this.#connections.set(deviceId, conn);
    socket.on('pong', () => (conn.alive = true));
    socket.on('message', (raw) => {
      conn.alive = true;
      void this.#onMessage(conn, raw.toString()).catch((err: unknown) => this.#log.error({ err, deviceId }, 'runner message failed'));
    });
    socket.on('close', () => this.#onClose(conn));
    socket.on('error', (err) => this.#log.debug({ err, deviceId }, 'runner socket error'));
    this.#send(conn, { t: 'hello', deviceId, protocol: RUNNER_PROTOCOL_VERSION, features: SERVER_RUNNER_FEATURES, ...serverContractInfo() });
    if (!previous) this.#onStatus(deviceId, true);
  }

  disconnect(deviceId: Id, code: number = RUNNER_CLOSE.revoked, reason = 'revoked'): void {
    this.#connections.get(deviceId)?.socket.close(code, reason);
  }

  async #onMessage(conn: Connection, raw: string): Promise<void> {
    let msg: RunnerClientMessage;
    try {
      msg = runnerClientMessageSchema.parse(JSON.parse(raw));
    } catch {
      this.#send(conn, { t: 'error', code: 'bad_message', message: 'Invalid runner message' });
      return;
    }
    const handler = this.#handlers[msg.t] as MessageHandler<RunnerClientMessage>;
    await handler(conn, msg);
  }

  readonly #handlers = {
    hello: async (conn, msg) => {
      conn.helloReceived = true;
      conn.protocol = Math.max(1, Math.min(RUNNER_PROTOCOL_VERSION, msg.protocol ?? 1));
      conn.features = new Set((msg.features ?? []).filter((f) => (RUNNER_FEATURES as readonly string[]).includes(f)));
      conn.sandbox = msg.sandbox ? { kind: msg.sandbox.kind, reason: msg.sandbox.reason ?? null } : null;
      conn.onHello(msg);
      if (conn.protocol >= 2) await this.#resumeAfterHello(conn, msg.activeRuns ?? []);
    },
    ping: (conn, msg) => {
      this.#send(conn, { t: 'pong', ...(msg.id ? { id: msg.id } : {}) });
    },
    'run.accepted': (conn, msg) => {
      const run = this.#runs.get(msg.runId);
      const sandbox = agentRunSandbox(msg.sandbox);
      if (run && run.deviceId === conn.deviceId && sandbox) run.sink.isolation?.({ sandbox });
    },
    'local.sessions': (conn, msg) => this.#onLocalSessionsMessage(conn, msg),
    'local.read.result': (conn, msg) => {
      this.#settlePending(this.#reads, conn, msg.requestId, msg.error, msg.text, 'The device returned no content');
    },
    'local.attach.result': (conn, msg) => this.#onLive(conn, msg),
    'local.output': (conn, msg) => this.#onLive(conn, msg),
    'local.resized': (conn, msg) => this.#onLive(conn, msg),
    'local.detached': (conn, msg) => this.#onLive(conn, msg),
    'local.input.rejected': (conn, msg) => this.#onLive(conn, msg),
    'orca.handoff.result': (conn, msg) => {
      this.#settlePending(this.#handoffs, conn, msg.requestId, msg.error, msg.result, 'The device returned no answer');
    },
    'review.git.result': (conn, msg) => {
      this.#settlePending(this.#reviews, conn, msg.requestId, msg.error, msg.result, 'The device returned no answer');
    },
    'device.providers': (conn, msg) => {
      if (conn.features.has('provider_status')) this.#onProviders(conn.deviceId, msg.providers);
    },
    'run.snapshot': (conn, msg) => {
      const run = this.#own(conn, msg.runId);
      if (!run || !conn.features.has('result_snapshots')) return;
      run.sink.snapshot?.({ cwd: msg.cwd, commit: msg.commit, head: msg.head, branch: msg.branch ?? null });
    },
    'claude.list.result': (conn, msg) => {
      this.#settleClaude(conn, msg.requestId, 'list', msg.error, msg.sessions ? { kind: 'list', sessions: msg.sessions } : null);
    },
    'claude.read.result': (conn, msg) => {
      this.#settleClaude(conn, msg.requestId, 'read', msg.error, msg.transcript ? { kind: 'read', transcript: msg.transcript } : null);
    },
    'judge.result': (conn, msg) => {
      const pending = this.#judges.get(msg.requestId);
      if (!pending || pending.deviceId !== conn.deviceId) return;
      if (msg.text !== undefined && msg.code === undefined && msg.error === undefined) pending.resolve({ ok: true, text: msg.text, model: msg.model ?? null });
      else pending.resolve({ ok: false, code: judgeCode(msg.code), error: msg.error ?? 'The device returned no answer' });
    },
    'provider.login.url': (conn, msg) => this.#onLoginMessage(conn, msg),
    'provider.login.done': (conn, msg) => this.#onLoginMessage(conn, msg),
    'run.rejected': (conn, msg) => {
      const run = this.#own(conn, msg.runId);
      if (!run) return;
      this.#end(run);
      run.sink.done({ status: 'failed', result: null, error: rejectionMessage(msg.code, msg.message) });
    },
    'run.event': (conn, msg) => this.#onRunEvent(conn, msg),
    'run.approval.request': (conn, msg) => {
      const run = this.#own(conn, msg.runId);
      if (!run || !this.#fresh(conn, run, msg.seq)) return;
      this.#approval(run, msg);
    },
    'run.done': (conn, msg) => this.#onRunDone(conn, msg),
  } satisfies MessageHandlers;

  #onLocalSessionsMessage(conn: Connection, msg: Extract<RunnerClientMessage, { t: 'local.sessions' }>): void {
    if (!conn.features.has('local_sessions')) return;
    if (msg.source === 'orca' && !conn.features.has('local_sessions_orca')) return;
    if (msg.source === 'rex' && !conn.features.has('local_sessions_rex')) return;
    const sessions = msg.sessions.filter((s) => s.source === msg.source);
    let tools = this.#local.get(conn.deviceId);
    if (!tools) this.#local.set(conn.deviceId, (tools = new Map()));
    const prev = tools.get(msg.source);
    const next: DeviceLocalState = { available: msg.available, error: msg.error ?? null, sessions, updatedAt: new Date().toISOString(), version: msg.version ?? null };
    tools.set(msg.source, next);
    if (!prev || JSON.stringify({ ...prev, updatedAt: '' }) !== JSON.stringify({ ...next, updatedAt: '' })) this.#onLocalSessions(conn.deviceId, msg.source);
  }

  #settlePending<T>(map: Map<string, PendingAnswer<T>>, conn: Connection, requestId: string, error: string | undefined, value: T | undefined, fallback: string): void {
    const pending = map.get(requestId);
    if (!pending || pending.deviceId !== conn.deviceId) return;
    map.delete(requestId);
    clearTimeout(pending.timer);
    if (error !== undefined || value === undefined) pending.reject(new Error(error ?? fallback));
    else pending.resolve(value);
  }

  #onRunEvent(conn: Connection, msg: Extract<RunnerClientMessage, { t: 'run.event' }>): void {
    const run = this.#own(conn, msg.runId);
    if (!run || !this.#fresh(conn, run, msg.seq)) return;
    const parsed = agentRunEventSchema.safeParse(msg.event);
    if (!parsed.success) {
      this.#log.warn({ deviceId: conn.deviceId, runId: run.runId, eventType: msg.event.type, issues: contractIssues(parsed.error) }, 'dropped an invalid run event from a runner');
      return;
    }
    const event = parsed.data;
    if (event.type !== 'done' && event.type !== 'status') run.sink.event(event);
  }

  #onRunDone(conn: Connection, msg: Extract<RunnerClientMessage, { t: 'run.done' }>): void {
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
  }

  #own(conn: Connection, runId: Id): DeviceRun | null {
    const run = this.#runs.get(runId);
    return run && run.deviceId === conn.deviceId ? run : null;
  }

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
    for (const run of [...this.#runs.values()]) {
      if (run.deviceId !== conn.deviceId || listed.has(run.runId) || !run.graceTimer) continue;
      this.#end(run);
      run.sink.done({ status: 'failed', result: null, error: 'The device lost the run (e.g. the app was closed); start it again.' });
    }
  }

  #onClose(conn: Connection): void {
    if (this.#connections.get(conn.deviceId) !== conn) return;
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

  runnerFor(deviceId: Id): Runner {
    return {
      id: `device:${deviceId}`,
      kind: 'device',
      isAvailable: () => this.isOnline(deviceId),
      start: async (job: RunnerJob, sink: RunnerSink): Promise<RunnerExecution> => {
        const conn = this.#connections.get(deviceId);
        if (!conn) throw new Error('The device is offline');
        const run = this.#track(job.runId, deviceId, sink as DeviceRunSink);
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

function judgeCode(code: string | undefined): Extract<RunnerJudgeAnswer, { ok: false }>['code'] {
  return (RUNNER_JUDGE_ERROR_CODES as readonly string[]).includes(code ?? '') ? (code as RunnerJudgeErrorCode) : 'failed';
}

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
