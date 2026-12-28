import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { PREVIEW_LIMITS, type Id } from '@hive/contracts';
import { mayVisit, previewStanding, type PreviewSource } from './access.ts';
import { newPreviewLabel, type PreviewAddress } from './address.ts';
import { TunnelAgent } from './tunnel-agent.ts';

export const RECHECK_EVERY_MS = 5000;
const UNCHECKED_AT_MOST_MS = 30_000;
const TICKET_TTL_MS = 60_000;
const TICKETS_AT_ONCE = 100;
const GRANTS_AT_ONCE = 100;

type Person = { userId: Id; sessionId: Id };
type PersonOnServer = { id: Id; sessionId: Id };
export type PreviewCloseReason = 'owner' | 'time_limit' | 'run_ended' | 'not_allowed' | 'device' | 'check_failed' | 'shutdown';

export interface Grant extends Person {
  sockets: Set<Duplex>;
  webSockets: number;
  requests: number;
  tokens: number;
  refilledAt: number;
}

export interface OpenPreview {
  id: Id;
  label: string;
  runId: Id;
  orgId: Id;
  deviceId: Id;
  ownerId: Id;
  appPort: number;
  openedAt: number;
  closesAt: number;
  checkedAt: number;
  timer: NodeJS.Timeout;
  agent: TunnelAgent;
  tickets: Map<string, Person & { expiresAt: number }>;
  grants: Map<string, Grant>;
  refused: { count: number; since: number };
}

export type OpeningFailure = 'too_many' | 'no_answer' | 'unavailable';

const secret = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export class Previews {
  readonly address: PreviewAddress | null;
  readonly #rt: PreviewSource;
  readonly #byLabel = new Map<string, OpenPreview>();
  readonly #opening = new Map<Id, Id>();
  readonly #sweeper: NodeJS.Timeout;
  #sweeping = false;

  constructor(rt: PreviewSource, address: PreviewAddress | null) {
    this.#rt = rt;
    this.address = address;
    rt.hub.tunnels.onEnded = (id, reason) => {
      const preview = this.list().find((p) => p.id === id);
      if (preview) this.#close(preview, reason === 'expired' ? 'time_limit' : reason === 'app_ended' ? 'run_ended' : 'device');
    };
    this.#sweeper = setInterval(() => void this.sweep(), RECHECK_EVERY_MS);
    this.#sweeper.unref();
  }

  list(): OpenPreview[] {
    return [...this.#byLabel.values()];
  }

  ofRun(runId: Id): OpenPreview | null {
    return this.list().find((p) => p.runId === runId) ?? null;
  }

  byLabel(label: string): OpenPreview | null {
    const preview = this.#byLabel.get(label);
    return preview && preview.closesAt > Date.now() ? preview : null;
  }

  async open(run: { runId: Id; orgId: Id; deviceId: Id; ownerId: Id }): Promise<OpenPreview | OpeningFailure> {
    const existing = this.ofRun(run.runId);
    if (existing) return existing;
    if (this.#opening.has(run.runId)) return 'no_answer';
    const devices = [...this.list().map((p) => p.deviceId), ...this.#opening.values()];
    if (devices.length >= PREVIEW_LIMITS.perServer || devices.filter((d) => d === run.deviceId).length >= PREVIEW_LIMITS.perDevice) return 'too_many';
    this.#opening.set(run.runId, run.deviceId);
    try {
      return await this.#openOnDevice(run);
    } finally {
      this.#opening.delete(run.runId);
    }
  }

  async #openOnDevice(run: { runId: Id; orgId: Id; deviceId: Id; ownerId: Id }): Promise<OpenPreview | OpeningFailure> {
    const { tunnels } = this.#rt.hub;
    const id = randomUUID();
    const opening = await tunnels.open(run.deviceId, id, run.runId, PREVIEW_LIMITS.openMs);
    if (!opening.ok) return opening.reason === 'busy' ? 'too_many' : opening.reason === 'offline' ? 'no_answer' : 'unavailable';
    const now = Date.now();
    const preview: OpenPreview = {
      ...run,
      id,
      label: newPreviewLabel(),
      appPort: opening.appPort,
      openedAt: now,
      closesAt: now + PREVIEW_LIMITS.openMs,
      checkedAt: now,
      timer: setTimeout(() => this.#close(preview, 'time_limit'), PREVIEW_LIMITS.openMs),
      agent: new TunnelAgent(() => this.connect(preview), PREVIEW_LIMITS.connections - PREVIEW_LIMITS.webSockets),
      tickets: new Map(),
      grants: new Map(),
      refused: { count: 0, since: now },
    };
    preview.timer.unref();
    this.#byLabel.set(preview.label, preview);
    if (await this.#stillAllowed(preview)) {
      this.#announce(preview);
      return preview;
    }
    this.#close(preview, 'not_allowed');
    return 'unavailable';
  }

  ticketUrl(preview: OpenPreview, person: PersonOnServer): string | null {
    if (!this.address) return null;
    const now = Date.now();
    for (const [key, ticket] of preview.tickets) if (ticket.expiresAt <= now || preview.tickets.size >= TICKETS_AT_ONCE) preview.tickets.delete(key);
    const ticket = secret();
    preview.tickets.set(digest(ticket), { userId: person.id, sessionId: person.sessionId, expiresAt: now + TICKET_TTL_MS });
    return `${this.address.originOf(preview.label)}/.hive5/open#${ticket}`;
  }

  async redeem(preview: OpenPreview, ticket: string): Promise<string | null> {
    const key = digest(ticket);
    const issued = preview.tickets.get(key);
    preview.tickets.delete(key);
    if (!issued || issued.expiresAt <= Date.now()) return null;
    const { userId, sessionId } = issued;
    if (!(await mayVisit(this.#rt, { userId, sessionId }, preview.runId)) || this.byLabel(preview.label) !== preview) return null;
    const oldest = preview.grants.keys().next();
    if (preview.grants.size >= GRANTS_AT_ONCE && !oldest.done) this.#dropGrant(preview, oldest.value);
    const token = secret();
    preview.grants.set(digest(token), { userId, sessionId, sockets: new Set(), webSockets: 0, requests: 0, tokens: 0, refilledAt: 0 });
    this.#audit(preview, 'visited', userId, {});
    this.#announce(preview);
    return token;
  }

  connect(preview: OpenPreview): Promise<Duplex> {
    return this.#rt.hub.tunnels.connect(preview.id);
  }

  grantOf(preview: OpenPreview, tokens: string[]): Grant | null {
    for (const token of tokens) {
      const grant = preview.grants.get(digest(token));
      if (grant) return grant;
    }
    return null;
  }

  closeByOwner(runId: Id): void {
    const preview = this.ofRun(runId);
    if (preview) this.#close(preview, 'owner');
  }

  endOfRun(runId: Id): void {
    const preview = this.ofRun(runId);
    if (preview) this.#close(preview, 'run_ended');
  }

  async sweep(): Promise<void> {
    for (const preview of this.list()) if (Date.now() - preview.checkedAt > UNCHECKED_AT_MOST_MS) this.#close(preview, 'check_failed');
    if (this.#sweeping) return;
    this.#sweeping = true;
    await Promise.all(this.list().map((preview) => this.#recheck(preview))).finally(() => (this.#sweeping = false));
  }

  shutdown(): void {
    clearInterval(this.#sweeper);
    for (const preview of this.list()) this.#close(preview, 'shutdown');
  }

  async #recheck(preview: OpenPreview): Promise<void> {
    const startedAt = Date.now();
    try {
      if (!(await this.#stillAllowed(preview))) return this.#close(preview, 'not_allowed');
      const people = [...preview.grants];
      const allowed = await Promise.all(people.map(([, grant]) => mayVisit(this.#rt, grant, preview.runId)));
      const lost = people.filter((_, i) => !allowed[i]);
      for (const [key] of lost) this.#dropGrant(preview, key);
      if (lost.length) this.#announce(preview);
      preview.checkedAt = startedAt;
    } catch (err) {
      this.#rt.ctx.log.warn({ err, runId: preview.runId }, 'could not check the access to a preview; closing it');
      this.#close(preview, 'check_failed');
    }
  }

  async #stillAllowed({ runId, deviceId, ownerId }: OpenPreview): Promise<boolean> {
    const [standing, ownerReads] = await Promise.all([previewStanding(this.#rt, runId), this.#rt.ctx.services.agents.canReadRun(ownerId, runId)]);
    return standing.refusal === null && standing.environment?.deviceId === deviceId && standing.ownerId === ownerId && ownerReads;
  }

  #dropGrant(preview: OpenPreview, key: string): void {
    const grant = preview.grants.get(key);
    preview.grants.delete(key);
    for (const socket of grant?.sockets ?? []) socket.destroy();
  }

  #close(preview: OpenPreview, reason: PreviewCloseReason): void {
    if (this.#byLabel.get(preview.label) !== preview) return;
    this.#byLabel.delete(preview.label);
    clearTimeout(preview.timer);
    preview.tickets.clear();
    for (const key of [...preview.grants.keys()]) this.#dropGrant(preview, key);
    this.#rt.hub.tunnels.close(preview.id);
    preview.agent.destroy();
    if (reason === 'shutdown') return;
    this.#audit(preview, 'closed', reason === 'owner' ? preview.ownerId : null, { reason });
    this.#announce(preview);
  }

  #announce({ runId, deviceId, ownerId, grants }: OpenPreview): void {
    const users = [...new Set([ownerId, ...[...grants.values()].map((g) => g.userId)])];
    this.#rt.ctx.bus.emit('runner.preview.changed', { runId, deviceId }, { audience: { users } }).catch((err: unknown) => this.#rt.ctx.log.warn({ err, runId }, 'preview broadcast failed'));
  }

  #audit(preview: OpenPreview, what: 'visited' | 'closed', userId: Id | null, data: Record<string, string>): void {
    const actor = userId ? { kind: 'user' as const, id: userId } : { kind: 'system' as const };
    this.#rt.ctx
      .audit({ orgId: preview.orgId, actor, action: `runner.preview.${what}`, target: preview.runId, data: { deviceId: preview.deviceId, ...data } })
      .catch((err: unknown) => this.#rt.ctx.log.warn({ err, runId: preview.runId }, 'preview audit entry failed'));
  }
}
