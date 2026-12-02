import { randomUUID } from 'node:crypto';
import {
  LOCAL_LIVE_LEASE_MS,
  type ExternalWorkspaceSource,
  type HiveEventMap,
  type Id,
  type JsonObject,
  type LocalLiveAttachResponse,
  type LocalLiveEndReason,
  type LocalLiveMode,
} from '@hive/contracts';
import { HttpError, notFound, sm } from '../../sdk.ts';
import type { LiveEvent, RunnerHub } from './hub.ts';

/** open views per person (every tab and device together) */
const MAX_VIEWS_PER_USER = 4;
/** typing relayed per view: at most this many bytes per second (the device has its own limit) */
const MAX_INPUT_BYTES_PER_SECOND = 64 * 1024;

/** the tools with a live view: herdr (PLQ-470), Rex (PLQ-547) and Orca (PLQ-545) */
export const LIVE_SOURCES = ['herdr', 'rex', 'orca'] as const satisfies readonly ExternalWorkspaceSource[];
export type LiveSource = (typeof LIVE_SOURCES)[number];

type LiveEventType = 'runner.local_live.output' | 'runner.local_live.resized' | 'runner.local_live.detached';

export interface LiveViewsDeps {
  hub: RunnerHub;
  /** deliver one event to the view's owner (every tab of theirs; the page filters by attach id) */
  emit: <K extends LiveEventType>(type: K, payload: HiveEventMap[K], userId: Id) => Promise<void>;
  /** audit-log entry (never the typed text) */
  audit: (entry: { orgId: Id; userId: Id; action: string; target: Id; data: JsonObject }) => Promise<void>;
  leaseMs?: number;
}

interface View {
  attachId: string;
  userId: Id;
  orgId: Id;
  deviceId: Id;
  sessionId: string;
  /** the tool (audit action `runner.<source>.control_started`) */
  source: LiveSource;
  mode: LocalLiveMode;
  lease: NodeJS.Timeout;
  inputs: number;
  bytes: number;
  window: { start: number; bytes: number };
  ended: boolean;
}

const rateLimited = () => new HttpError(429, 'rate_limited', sm('tooFastSlowDownTyping'));

/**
 * Live views of herdr (PLQ-470, D38), Rex (PLQ-547) and Orca (PLQ-545) sessions relayed through the device: who opened which one,
 * a lease the page renews (a closed tab does not keep a view open), the input path and the audit
 * of control sessions. Only the device owner opens views (checked by the route); only the view's
 * owner may type into it, resize it, subscribe to it or close it.
 */
export class LiveViews {
  readonly #views = new Map<string, View>();
  readonly #deps: LiveViewsDeps;
  readonly #leaseMs: number;

  constructor(deps: LiveViewsDeps) {
    this.#deps = deps;
    this.#leaseMs = deps.leaseMs ?? LOCAL_LIVE_LEASE_MS;
  }

  async open(input: {
    userId: Id;
    orgId: Id;
    deviceId: Id;
    sessionId: string;
    agent: string | null;
    mode: LocalLiveMode;
    cols: number;
    rows: number;
    keepSize?: boolean;
    /** the session's tool (default herdr) */
    source?: LiveSource;
  }): Promise<LocalLiveAttachResponse> {
    const mine = [...this.#views.values()].filter((v) => v.userId === input.userId);
    if (mine.length >= MAX_VIEWS_PER_USER) throw new HttpError(429, 'rate_limited', sm('tooManyHerdrSessionViewsOpen'));
    const attachId = `lv_${randomUUID()}`;
    const view: View = {
      attachId,
      userId: input.userId,
      orgId: input.orgId,
      deviceId: input.deviceId,
      sessionId: input.sessionId,
      source: input.source ?? 'herdr',
      mode: input.mode,
      lease: this.#lease(attachId),
      inputs: 0,
      bytes: 0,
      window: { start: Date.now(), bytes: 0 },
      ended: false,
    };
    this.#views.set(attachId, view);
    let opened;
    try {
      opened = await this.#deps.hub.openLive(
        input.deviceId,
        attachId,
        { sessionId: input.sessionId, mode: input.mode, cols: input.cols, rows: input.rows, ...(input.keepSize ? { keepSize: true } : {}) },
        (e) => this.#onEvent(view, e),
      );
    } catch (err) {
      clearTimeout(view.lease);
      this.#views.delete(attachId);
      throw new HttpError(400, 'bad_request', (err as Error).message);
    }
    if (view.mode === 'control') {
      await this.#deps.audit({
        orgId: view.orgId,
        userId: view.userId,
        action: `runner.${view.source}.control_started`,
        target: view.deviceId,
        data: { sessionId: view.sessionId, agent: input.agent, flavor: opened.flavor },
      });
    }
    return { attachId, mode: input.mode, ...opened };
  }

  #own(userId: Id, deviceId: Id, attachId: string): View {
    const v = this.#views.get(attachId);
    if (!v || v.userId !== userId || v.deviceId !== deviceId || v.ended) throw notFound(sm('herdrSessionViewAlreadyEndedOpen'));
    return v;
  }

  /** what the person typed (control views only) */
  input(userId: Id, deviceId: Id, attachId: string, data: string): void {
    const v = this.#own(userId, deviceId, attachId);
    if (v.mode !== 'control') throw new HttpError(409, 'conflict', sm('viewWatchOnlyTakeControlType'));
    const n = Buffer.byteLength(data, 'utf8');
    const now = Date.now();
    if (now - v.window.start >= 1000) v.window = { start: now, bytes: 0 };
    if (v.window.bytes + n > MAX_INPUT_BYTES_PER_SECOND) throw rateLimited();
    v.window.bytes += n;
    if (!this.#deps.hub.sendLive(attachId, { t: 'local.input', data })) {
      void this.#end(v, 'offline', true);
      throw notFound(sm('deviceNoLongerViewOpenAgain'));
    }
    v.inputs += 1;
    v.bytes += n;
    this.#renew(v);
  }

  resize(userId: Id, deviceId: Id, attachId: string, cols: number, rows: number): void {
    const v = this.#own(userId, deviceId, attachId);
    if (v.mode === 'control') this.#deps.hub.sendLive(attachId, { t: 'local.resize', cols, rows });
    this.#renew(v);
  }

  keepalive(userId: Id, deviceId: Id, attachId: string): void {
    this.#renew(this.#own(userId, deviceId, attachId));
  }

  async close(userId: Id, deviceId: Id, attachId: string): Promise<void> {
    const v = this.#views.get(attachId);
    if (!v || v.userId !== userId || v.deviceId !== deviceId) return;
    this.#deps.hub.closeLive(attachId);
    await this.#end(v, 'closed', false);
  }

  /** a device's import of a tool was switched off (only that tool's views end) or the device revoked (all) */
  async closeDevice(deviceId: Id, reason: LocalLiveEndReason = 'removed', source?: LiveSource): Promise<void> {
    for (const v of [...this.#views.values()]) {
      if (v.deviceId !== deviceId || (source !== undefined && v.source !== source)) continue;
      this.#deps.hub.closeLive(v.attachId);
      await this.#end(v, reason, true);
    }
  }

  /** the tool of an open view (null: no such view) */
  sourceOf(attachId: string): LiveSource | null {
    return this.#views.get(attachId)?.source ?? null;
  }

  get size(): number {
    return this.#views.size;
  }

  #lease(attachId: string): NodeJS.Timeout {
    const t = setTimeout(() => {
      const v = this.#views.get(attachId);
      if (!v) return;
      this.#deps.hub.closeLive(attachId);
      void this.#end(v, 'expired', true);
    }, this.#leaseMs);
    t.unref?.();
    return t;
  }

  #renew(v: View): void {
    clearTimeout(v.lease);
    v.lease = this.#lease(v.attachId);
  }

  #onEvent(v: View, e: LiveEvent): void {
    if (v.ended) return;
    const emit = (p: Promise<void>) => void p.catch(() => {});
    switch (e.t) {
      case 'output':
        emit(this.#deps.emit('runner.local_live.output', { attachId: v.attachId, seq: e.seq, dataBase64: e.dataBase64 }, v.userId));
        return;
      case 'resized':
        emit(this.#deps.emit('runner.local_live.resized', { attachId: v.attachId, cols: e.cols, rows: e.rows }, v.userId));
        return;
      case 'rejected':
        // the device's own rate limit: nothing to show besides the dropped keys
        return;
      case 'detached':
        emit(this.#end(v, e.reason, true));
        return;
    }
  }

  async #end(v: View, reason: LocalLiveEndReason, notify: boolean): Promise<void> {
    if (v.ended) return;
    v.ended = true;
    clearTimeout(v.lease);
    this.#views.delete(v.attachId);
    if (notify) await this.#deps.emit('runner.local_live.detached', { attachId: v.attachId, reason }, v.userId).catch(() => {});
    if (v.mode === 'control') {
      await this.#deps
        .audit({
          orgId: v.orgId,
          userId: v.userId,
          action: `runner.${v.source}.control_ended`,
          target: v.deviceId,
          // counts only: the typed text is never stored
          data: { sessionId: v.sessionId, inputs: v.inputs, bytes: v.bytes, reason },
        })
        .catch(() => {});
    }
  }

  dispose(): void {
    for (const v of this.#views.values()) clearTimeout(v.lease);
    this.#views.clear();
  }
}
