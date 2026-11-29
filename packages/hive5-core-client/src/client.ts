import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  CORE_CLIENT_REQUIREMENTS,
  CORE_CONTRACT_REVISION,
  coreCompatibility,
  coreCompatibilityMessage,
  readCoreContract,
  type CoreClientRequirements,
  type CoreCompatibility,
  type CoreContract,
} from '@hive/contracts';
import { encodeLine, LineTooLongError, NdjsonDecoder } from './ndjson.ts';
import {
  CORE_ERROR,
  CORE_PROTOCOL_VERSION,
  type CoreErrorData,
  type CoreEvent,
  type CoreMethod,
  type CoreMethods,
  type CoreNotificationMap,
  type CoreParams,
  type CoreResult,
  type CoreScreen,
  type CoreSession,
  type CoreSessionId,
  type EventsSubscribeParams,
  type JsonRpcErrorObject,
  type JsonRpcId,
  type ServerHelloResult,
  type SessionAttachParams,
  type SessionStartParams,
} from './protocol.ts';
import { toCoreErrorReason, type CoreErrorReason } from './error-reasons.ts';
import { parseCoreFrame, parseCoreNotification, parseCoreResult, type CoreFrame, type ParsedNotification } from './schema.ts';

/** Error returned by the daemon (or produced locally: disconnected / timeout). */
export class CoreRpcError extends Error {
  override name = 'CoreRpcError';
  readonly code: number;
  readonly data: CoreErrorData | undefined;

  constructor(code: number, message: string, data?: CoreErrorData) {
    super(message);
    this.code = code;
    this.data = data;
  }

  get reason(): CoreErrorReason | undefined {
    return toCoreErrorReason(this.data?.reason);
  }

  static from(err: JsonRpcErrorObject): CoreRpcError {
    return new CoreRpcError(err.code, err.message, err.data);
  }
}

/** local-only error codes (outside the daemon's range) */
export const CLIENT_ERROR = {
  disconnected: -32090,
  closed: -32091,
  /** the daemon answered with a result that does not match the protocol (PLQ-424) */
  invalidResponse: -32092,
} as const;

/**
 * The daemon cannot be used by this client: another protocol, or a contract revision outside what
 * the client supports. `message` is the Polish sentence for the UI („Hive5 Core wymaga
 * aktualizacji…”); `compatibility` says which side must be updated.
 */
export class CoreIncompatibleError extends CoreRpcError {
  override name = 'CoreIncompatibleError';
  readonly compatibility: Exclude<CoreCompatibility, { status: 'ok' }>;
  readonly coreVersion: string;

  constructor(compatibility: Exclude<CoreCompatibility, { status: 'ok' }>, coreVersion: string) {
    super(CORE_ERROR.unauthorized, coreCompatibilityMessage(compatibility, coreVersion) ?? 'Hive5 Core is incompatible', {
      reason: 'protocol_mismatch',
    });
    this.compatibility = compatibility;
    this.coreVersion = coreVersion;
  }
}

export type CoreFrameErrorKind = 'invalid-json' | 'invalid-frame' | 'invalid-notification' | 'invalid-result';

/**
 * A line the daemon sent that does not match the protocol. The client drops it (an invalid result
 * rejects its call with `CLIENT_ERROR.invalidResponse`), logs it and emits `frameError`; it is never
 * thrown into callers. `issues` names the fields, never their contents.
 */
export class CoreFrameError extends Error {
  override name = 'CoreFrameError';
  readonly kind: CoreFrameErrorKind;
  readonly method: string | null;
  readonly issues: string;

  constructor(kind: CoreFrameErrorKind, method: string | null, issues: string) {
    super(`hive5-core sent ${kind === 'invalid-json' ? 'a line that is not JSON' : `an invalid ${kind.slice('invalid-'.length)}${method ? ` (${method})` : ''}`}: ${issues}`);
    this.kind = kind;
    this.method = method;
    this.issues = issues;
  }
}

export interface CoreClientLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
}

const consoleLogger: CoreClientLogger = { warn: (message, meta) => console.warn(`[hive5-core-client] ${message}`, meta ?? '') };

export interface ReconnectOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  /** give up after this many consecutive failures (default: never) */
  maxAttempts?: number;
}

export interface Hive5CoreClientOptions {
  /** unix socket / named pipe path (see defaultSocketPath) */
  socketPath?: string;
  /** custom transport factory (tests, `hive5-core connect` over stdio) — wins over socketPath */
  connect?: () => Duplex | Promise<Duplex>;
  clientName: string;
  clientVersion: string;
  /** default per-call timeout (default 30 s; 0 = none) */
  requestTimeoutMs?: number;
  /** reconnect after the connection drops; subscriptions resume from their last seq */
  reconnect?: boolean | ReconnectOptions;
  /** where dropped (malformed) frames are logged (default: console.warn) */
  logger?: CoreClientLogger;
  /** protocol / contract revisions this client accepts (default: `CORE_CLIENT_REQUIREMENTS`) */
  requirements?: CoreClientRequirements;
}

export interface CallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SubscribeOptions extends Omit<EventsSubscribeParams, 'fromSeq'> {
  /** replay events after this seq (persist `subscription.lastSeq` to resume after a restart) */
  fromSeq?: number;
  onEvent: (event: CoreEvent) => void;
  /**
   * The daemon no longer has events after `fromSeq` (journal rotated). The subscription continues
   * with new events only; the caller should resync state with session.list / session.get.
   */
  onGap?: (info: { requestedSeq: number; oldestSeq: number | null }) => void;
}

export interface CoreSubscription {
  readonly id: string;
  /** seq of the last delivered event (dedupe/resume cursor) */
  readonly lastSeq: number;
  readonly headSeq: number;
  close(): Promise<void>;
}

export interface AttachOptions extends Omit<SessionAttachParams, 'sessionId'> {
  onOutput?: (data: Buffer, outputSeq: number) => void;
  onDetached?: (reason: CoreNotificationMap['session.detached']['reason']) => void;
}

export interface CoreAttachment {
  readonly attachmentId: string;
  readonly session: CoreSession;
  readonly screen: CoreScreen | null;
  detach(): Promise<void>;
}

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout | null;
  cleanup: () => void;
}

interface SubState {
  id: string;
  params: EventsSubscribeParams;
  onEvent: (event: CoreEvent) => void;
  onGap?: SubscribeOptions['onGap'];
  lastSeq: number;
  headSeq: number;
  closed: boolean;
}

interface AttachState {
  id: string;
  onOutput?: AttachOptions['onOutput'];
  onDetached?: AttachOptions['onDetached'];
}

export interface Hive5CoreClientEvents {
  /** connection lost (a reconnect may follow) */
  disconnect: [error: Error | null];
  /** reconnected and re-subscribed */
  reconnect: [hello: ServerHelloResult];
  /** every notification, after internal handling */
  notification: [method: string, params: unknown];
  /** reconnect gave up / close() called */
  close: [];
  error: [error: Error];
  /** a frame was dropped because it does not match the protocol (PLQ-424) */
  frameError: [error: CoreFrameError];
  /** a (re)connect found a daemon this client cannot use; reconnects keep trying */
  incompatible: [error: CoreIncompatibleError];
}

const MAX_ORPHANS = 10_000;

/**
 * JSON-RPC client for the `hive5-core` daemon (docs/HIVE5-CORE.md). One connection, typed methods,
 * event subscriptions with seq-based dedupe/replay and optional automatic reconnect.
 *
 * ```ts
 * const core = await Hive5CoreClient.connect({ socketPath, clientName: 'hive-server', clientVersion: '1.0.0', reconnect: true });
 * const sub = await core.subscribe({ fromSeq: savedSeq, labels: { 'hive.source': 'server' }, onEvent });
 * const { session } = await core.startSession({ kind: 'agent', cwd, agent: { prompt, permissionMode: 'ask_first' } });
 * ```
 */
export class Hive5CoreClient extends EventEmitter<Hive5CoreClientEvents> {
  readonly #opts: Hive5CoreClientOptions;
  readonly #reconnect: (Required<Omit<ReconnectOptions, 'maxAttempts'>> & { maxAttempts: number }) | null;
  #stream: Duplex | null = null;
  #decoder = new NdjsonDecoder();
  #nextId = 1;
  readonly #pending = new Map<JsonRpcId, Pending>();
  readonly #subs = new Map<string, SubState>();
  readonly #attachments = new Map<string, AttachState>();
  /** notifications for subscription ids not registered yet (response/notification race guard) */
  readonly #orphans = new Map<string, CoreEvent[]>();
  #hello: ServerHelloResult | null = null;
  #contract: CoreContract | null = null;
  #incompatible: CoreIncompatibleError | null = null;
  readonly #log: CoreClientLogger;
  #closed = false;
  #finished = false;
  #reconnecting: Promise<void> | null = null;

  private constructor(opts: Hive5CoreClientOptions) {
    super();
    this.#opts = opts;
    const r = opts.reconnect;
    this.#reconnect = r
      ? {
          initialDelayMs: (typeof r === 'object' && r.initialDelayMs) || 200,
          maxDelayMs: (typeof r === 'object' && r.maxDelayMs) || 10_000,
          maxAttempts: (typeof r === 'object' && r.maxAttempts) || Number.POSITIVE_INFINITY,
        }
      : null;
    this.#log = opts.logger ?? consoleLogger;
    // 'error' without listeners would throw — errors are reported through calls instead
    this.on('error', () => {});
  }

  /** Connect, send server.hello and return a ready client. */
  static async connect(opts: Hive5CoreClientOptions): Promise<Hive5CoreClient> {
    if (!opts.connect && !opts.socketPath) throw new TypeError('socketPath or connect is required');
    const client = new Hive5CoreClient(opts);
    await client.#open();
    return client;
  }

  get hello(): ServerHelloResult {
    if (!this.#hello) throw new CoreRpcError(CLIENT_ERROR.disconnected, 'not connected');
    return this.#hello;
  }

  get connected(): boolean {
    return this.#stream !== null && this.#hello !== null;
  }

  /** contract of the connected daemon (revision 0 + null capabilities = built before PLQ-424) */
  get contract(): CoreContract | null {
    return this.#contract;
  }

  /** set while the last (re)connect found an incompatible daemon (UI: „Hive5 Core wymaga aktualizacji”) */
  get incompatibility(): CoreIncompatibleError | null {
    return this.#incompatible;
  }

  // ---- connection --------------------------------------------------------------------------------

  async #open(): Promise<ServerHelloResult> {
    const stream = await this.#transport();
    this.#stream = stream;
    this.#decoder = new NdjsonDecoder();
    stream.on('data', (chunk: Buffer | string) => this.#onData(stream, chunk));
    stream.on('error', (err) => this.#onDrop(stream, err));
    stream.on('close', () => this.#onDrop(stream, null));
    stream.on('end', () => this.#onDrop(stream, null));
    const hello = (await this.#rawCall('server.hello', {
      client: { name: this.#opts.clientName, version: this.#opts.clientVersion },
      protocol: CORE_PROTOCOL_VERSION,
      contractRevision: CORE_CONTRACT_REVISION,
    }).catch((err: unknown) => {
      stream.destroy();
      throw err;
    })) as ServerHelloResult;
    const contract = readCoreContract(hello);
    const compatibility = coreCompatibility(contract, this.#opts.requirements ?? CORE_CLIENT_REQUIREMENTS);
    if (compatibility.status !== 'ok') {
      stream.destroy();
      const err = new CoreIncompatibleError(compatibility, hello.version);
      const changed = this.#incompatible?.message !== err.message;
      this.#incompatible = err;
      if (changed) {
        this.#log.warn(err.message, { core: hello.version, protocol: hello.protocol, contractRevision: contract.revision });
        this.emit('incompatible', err);
      }
      throw err;
    }
    this.#incompatible = null;
    this.#contract = contract;
    this.#hello = hello;
    return hello;
  }

  async #transport(): Promise<Duplex> {
    if (this.#opts.connect) return await this.#opts.connect();
    const path = this.#opts.socketPath!;
    return await new Promise<Duplex>((resolve, reject) => {
      const socket = createConnection(path);
      const onError = (err: Error) => reject(err);
      socket.once('error', onError);
      socket.once('connect', () => {
        socket.off('error', onError);
        resolve(socket);
      });
    });
  }

  #onData(stream: Duplex, chunk: Buffer | string): void {
    if (stream !== this.#stream) return;
    let lines: string[];
    try {
      lines = this.#decoder.push(chunk);
    } catch (err) {
      if (err instanceof LineTooLongError) stream.destroy(err);
      return;
    }
    for (const line of lines) {
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        this.#dropFrame(new CoreFrameError('invalid-json', null, `${Buffer.byteLength(line)} bytes`));
        continue;
      }
      const frame = parseCoreFrame(msg);
      if (frame.status === 'ok') this.#dispatch(frame.value);
      else if (frame.status === 'invalid') this.#dropFrame(new CoreFrameError('invalid-frame', null, frame.issues));
    }
  }

  #dropFrame(err: CoreFrameError): void {
    this.#log.warn(err.message, { kind: err.kind, method: err.method });
    this.emit('frameError', err);
  }

  #dispatch(frame: CoreFrame): void {
    if (frame.kind === 'notification') {
      const parsed = parseCoreNotification(frame.method, frame.params);
      if (parsed.status === 'invalid') this.#dropFrame(new CoreFrameError('invalid-notification', frame.method, parsed.issues));
      else if (parsed.status === 'ok') this.#onNotification(parsed.value);
      return;
    }
    if (frame.id === null) {
      // error without id (parse error on our side of the wire) — nothing to correlate
      if (frame.kind === 'error') this.emit('error', CoreRpcError.from(frame.error));
      return;
    }
    const pending = this.#pending.get(frame.id);
    if (!pending) return;
    this.#pending.delete(frame.id);
    pending.cleanup();
    if (frame.kind === 'error') {
      pending.reject(CoreRpcError.from(frame.error));
      return;
    }
    const result = parseCoreResult(pending.method, frame.result);
    if (result.status === 'invalid') {
      const err = new CoreFrameError('invalid-result', pending.method, result.issues);
      this.#dropFrame(err);
      pending.reject(new CoreRpcError(CLIENT_ERROR.invalidResponse, err.message, { reason: 'internal' }));
      return;
    }
    pending.resolve(result.status === 'ok' ? result.value : frame.result);
  }

  #onNotification(n: ParsedNotification): void {
    switch (n.method) {
      case 'unknown':
        return;
      case 'event': {
        const p = n.params;
        const sub = this.#subs.get(p.subscriptionId);
        if (!sub) {
          const list = this.#orphans.get(p.subscriptionId) ?? [];
          if (list.length < MAX_ORPHANS) list.push(p.event);
          this.#orphans.set(p.subscriptionId, list);
          break;
        }
        this.#deliver(sub, p.event);
        break;
      }
      case 'events.overflow': {
        const p = n.params;
        const sub = this.#subs.get(p.subscriptionId);
        if (sub && !sub.closed) {
          this.#subs.delete(sub.id);
          void this.#resubscribe(sub).catch((err) => this.emit('error', err as Error));
        }
        break;
      }
      case 'terminal.output': {
        const p = n.params;
        this.#attachments.get(p.attachmentId)?.onOutput?.(Buffer.from(p.dataBase64, 'base64'), p.outputSeq);
        break;
      }
      case 'session.detached': {
        const p = n.params;
        const a = this.#attachments.get(p.attachmentId);
        if (a) {
          this.#attachments.delete(p.attachmentId);
          a.onDetached?.(p.reason);
        }
        break;
      }
    }
    this.emit('notification', n.method, n.params);
  }

  #deliver(sub: SubState, event: CoreEvent): void {
    if (sub.closed || event.seq <= sub.lastSeq) return; // duplicate after replay/resubscribe
    sub.lastSeq = event.seq;
    try {
      sub.onEvent(event);
    } catch (err) {
      this.emit('error', err as Error);
    }
  }

  #onDrop(stream: Duplex, err: Error | null): void {
    if (stream !== this.#stream) return;
    this.#stream = null;
    this.#hello = null;
    stream.destroy();
    const failure = new CoreRpcError(CLIENT_ERROR.disconnected, err ? `hive5-core connection lost: ${err.message}` : 'hive5-core connection closed');
    for (const [id, p] of this.#pending) {
      this.#pending.delete(id);
      p.cleanup();
      p.reject(failure);
    }
    for (const a of this.#attachments.values()) a.onDetached?.('shutdown');
    this.#attachments.clear();
    this.#orphans.clear();
    this.emit('disconnect', err);
    if (this.#closed) return;
    if (this.#reconnect) this.#reconnecting ??= this.#reconnectLoop().finally(() => (this.#reconnecting = null));
    else this.#finish();
  }

  async #reconnectLoop(): Promise<void> {
    const r = this.#reconnect!;
    let delay = r.initialDelayMs;
    for (let attempt = 1; !this.#closed; attempt++) {
      await new Promise((res) => setTimeout(res, delay * (0.8 + Math.random() * 0.4)).unref());
      if (this.#closed) return;
      try {
        const hello = await this.#open();
        const subs = [...this.#subs.values()];
        this.#subs.clear();
        for (const sub of subs) if (!sub.closed) await this.#resubscribe(sub);
        this.emit('reconnect', hello);
        return;
      } catch {
        this.#stream?.destroy();
        this.#stream = null;
        if (attempt >= r.maxAttempts) {
          this.#finish();
          return;
        }
        delay = Math.min(delay * 2, r.maxDelayMs);
      }
    }
  }

  #finish(): void {
    if (this.#finished) return;
    this.#finished = true;
    this.#closed = true;
    for (const sub of this.#subs.values()) sub.closed = true;
    this.#subs.clear();
    this.emit('close');
  }

  /** Close the connection (no reconnect). Subscriptions end on the daemon side automatically. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const stream = this.#stream;
    if (stream) {
      await new Promise<void>((resolve) => {
        stream.once('close', () => resolve());
        stream.end();
        setTimeout(() => {
          stream.destroy();
          resolve();
        }, 500).unref();
      });
    }
    this.#finish();
  }

  // ---- calls -------------------------------------------------------------------------------------

  #rawCall(method: string, params: unknown, options: CallOptions = {}): Promise<unknown> {
    const stream = this.#stream;
    if (!stream || this.#closed) return Promise.reject(new CoreRpcError(this.#closed ? CLIENT_ERROR.closed : CLIENT_ERROR.disconnected, 'hive5-core is not connected'));
    const id = this.#nextId++;
    const timeoutMs = options.timeoutMs ?? this.#opts.requestTimeoutMs ?? 30_000;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (this.#pending.delete(id)) {
          pending.cleanup();
          reject(options.signal?.reason instanceof Error ? options.signal.reason : new CoreRpcError(CORE_ERROR.timeout, `${method} aborted`));
        }
      };
      const pending: Pending = {
        method,
        resolve,
        reject,
        timer:
          timeoutMs > 0
            ? setTimeout(() => {
                if (this.#pending.delete(id)) {
                  pending.cleanup();
                  reject(new CoreRpcError(CORE_ERROR.timeout, `${method} timed out after ${timeoutMs} ms`, { reason: 'timeout' }));
                }
              }, timeoutMs)
            : null,
        cleanup: () => {
          if (pending.timer) clearTimeout(pending.timer);
          options.signal?.removeEventListener('abort', onAbort);
        },
      };
      pending.timer?.unref();
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });
      this.#pending.set(id, pending);
      const request = params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params };
      stream.write(encodeLine(request));
    });
  }

  /** Typed JSON-RPC call. Waits for an in-progress reconnect first. */
  async call<M extends CoreMethod>(
    method: M,
    ...args: undefined extends CoreParams<M> ? [params?: CoreParams<M>, options?: CallOptions] : [params: CoreParams<M>, options?: CallOptions]
  ): Promise<CoreResult<M>> {
    if (this.#reconnecting) await this.#reconnecting;
    const [params, options] = args;
    return (await this.#rawCall(method, params, options)) as CoreResult<M>;
  }

  // ---- typed helpers -----------------------------------------------------------------------------

  status(): Promise<CoreMethods['server.status']['result']> {
    return this.call('server.status');
  }

  startSession(params: SessionStartParams, options?: CallOptions): Promise<CoreMethods['session.start']['result']> {
    return this.call('session.start', params, options);
  }

  listSessions(params?: CoreParams<'session.list'>): Promise<CoreSession[]> {
    return this.call('session.list', params).then((r) => r.sessions);
  }

  getSession(sessionId: CoreSessionId): Promise<CoreSession> {
    return this.call('session.get', { sessionId }).then((r) => r.session);
  }

  send(params: CoreParams<'session.send'>): Promise<CoreResult<'session.send'>> {
    return this.call('session.send', params);
  }

  /** shorthand for send with mode 'steer' */
  steer(sessionId: CoreSessionId, text: string): Promise<CoreResult<'session.send'>> {
    return this.send({ sessionId, text, mode: 'steer' });
  }

  interrupt(sessionId: CoreSessionId, reason?: string): Promise<CoreSession> {
    return this.call('session.interrupt', reason ? { sessionId, reason } : { sessionId }).then((r) => r.session);
  }

  kill(params: CoreParams<'session.kill'>): Promise<CoreSession | null> {
    return this.call('session.kill', params).then((r) => r.session);
  }

  read(params: CoreParams<'session.read'>): Promise<CoreResult<'session.read'>> {
    return this.call('session.read', params);
  }

  approve(params: CoreParams<'session.approve'>): Promise<CoreSession> {
    return this.call('session.approve', params).then((r) => r.session);
  }

  ack(sessionId: CoreSessionId): Promise<CoreSession> {
    return this.call('session.ack', { sessionId }).then((r) => r.session);
  }

  terminalInput(params: CoreParams<'terminal.input'>): Promise<void> {
    return this.call('terminal.input', params).then(() => undefined);
  }

  resize(sessionId: CoreSessionId, cols: number, rows: number): Promise<void> {
    return this.call('terminal.resize', { sessionId, cols, rows }).then(() => undefined);
  }

  /** Attach to a session's live output (terminal) / control. Not restored after a reconnect. */
  async attach(sessionId: CoreSessionId, options: AttachOptions = {}): Promise<CoreAttachment> {
    const { onOutput, onDetached, ...rest } = options;
    const res = await this.call('session.attach', { sessionId, ...rest });
    const state: AttachState = { id: res.attachmentId, ...(onOutput ? { onOutput } : {}), ...(onDetached ? { onDetached } : {}) };
    this.#attachments.set(res.attachmentId, state);
    return {
      attachmentId: res.attachmentId,
      session: res.session,
      screen: res.screen,
      detach: async () => {
        if (!this.#attachments.delete(res.attachmentId)) return;
        if (this.connected) await this.call('session.detach', { attachmentId: res.attachmentId }).catch(() => {});
      },
    };
  }

  /**
   * Subscribe to events. Replays events after `fromSeq`, then streams live ones; duplicates
   * (seq ≤ lastSeq) are dropped. With `reconnect`, the subscription is renewed from `lastSeq`.
   */
  async subscribe(options: SubscribeOptions): Promise<CoreSubscription> {
    const { onEvent, onGap, fromSeq, ...filter } = options;
    const sub: SubState = {
      id: '',
      params: filter,
      onEvent,
      ...(onGap ? { onGap } : {}),
      lastSeq: fromSeq ?? -1,
      headSeq: 0,
      closed: false,
    };
    await this.#subscribeState(sub, fromSeq);
    return this.#handle(sub);
  }

  #handle(sub: SubState): CoreSubscription {
    return {
      get id() {
        return sub.id;
      },
      get lastSeq() {
        return Math.max(sub.lastSeq, 0);
      },
      get headSeq() {
        return sub.headSeq;
      },
      close: async () => {
        if (sub.closed) return;
        sub.closed = true;
        this.#subs.delete(sub.id);
        if (this.connected) await this.call('events.unsubscribe', { subscriptionId: sub.id }).catch(() => {});
      },
    };
  }

  async #subscribeState(sub: SubState, fromSeq: number | undefined): Promise<void> {
    let res: CoreResult<'events.subscribe'>;
    let gapped = false;
    try {
      res = (await this.#rawCall('events.subscribe', fromSeq === undefined ? sub.params : { ...sub.params, fromSeq })) as CoreResult<'events.subscribe'>;
    } catch (err) {
      if (err instanceof CoreRpcError && err.code === CORE_ERROR.replayGap && fromSeq !== undefined) {
        sub.onGap?.({ requestedSeq: fromSeq, oldestSeq: typeof err.data?.oldestSeq === 'number' ? err.data.oldestSeq : null });
        res = (await this.#rawCall('events.subscribe', sub.params)) as CoreResult<'events.subscribe'>;
        gapped = true;
      } else throw err;
    }
    sub.id = res.subscriptionId;
    sub.headSeq = res.headSeq;
    // live-only subscription (new, or continuing after a gap): the cursor starts at the head
    if (gapped || (sub.lastSeq < 0 && fromSeq === undefined)) sub.lastSeq = Math.max(sub.lastSeq, res.headSeq);
    this.#subs.set(sub.id, sub);
    const early = this.#orphans.get(sub.id);
    if (early) {
      this.#orphans.delete(sub.id);
      for (const e of early) this.#deliver(sub, e);
    }
  }

  async #resubscribe(sub: SubState): Promise<void> {
    await this.#subscribeState(sub, Math.max(sub.lastSeq, 0));
  }
}
