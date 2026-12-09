import type { AutomationPollState, Id, IsoDate, JsonObject } from '@hive/contracts';
import { AUTOMATION_POLL_MAX_INTERVAL_SECONDS, AUTOMATION_POLL_MIN_INTERVAL_SECONDS } from '@hive/contracts';
import type { AppPlugin, AppPoller, WebhookEvent } from '@hive/plugin-sdk';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import type { AutomationEngine } from './engine.ts';
import { matchesEventName } from './filter.ts';
import type { Integrations } from './integrations.ts';
import type { AutomationsRepo } from './repo.ts';
import { renderDeep, renderTemplate } from './template.ts';
import type { AutomationDef, PollerStatus, PollTrigger } from './types.ts';

/** Pollers of an app plugin (`AppPlugin.pollers`, plugin-sdk v2). */
export type AppPollerDef = AppPoller;

export function pollersOf(plugin: AppPlugin | null | undefined): Record<string, AppPollerDef> {
  const p = plugin?.pollers;
  return p && typeof p === 'object' ? p : {};
}

/** Poller of an app that emits `event` (exact id, or the first whose events match). */
export function pollerFor(plugin: AppPlugin | null | undefined, event: string): { id: string; def: AppPollerDef } | null {
  const pollers = pollersOf(plugin);
  if (pollers[event]) return { id: event, def: pollers[event] };
  for (const [id, def] of Object.entries(pollers)) {
    if (def.events.some((e) => matchesEventName(event, e) || matchesEventName(e, event))) return { id, def };
  }
  return null;
}

export const DEFAULT_POLL_INTERVAL_SECONDS = 300;
/** longest backoff after repeated failures */
const MAX_BACKOFF_SECONDS = 3600;
const SEEN_RETENTION_DAYS = 30;

export function clampInterval(seconds: number): number {
  if (!Number.isFinite(seconds)) return DEFAULT_POLL_INTERVAL_SECONDS;
  return Math.min(Math.max(Math.round(seconds), AUTOMATION_POLL_MIN_INTERVAL_SECONDS), AUTOMATION_POLL_MAX_INTERVAL_SECONDS);
}

/** Seconds until the next poll after `failures` consecutive errors (exponential, capped). */
export function backoffSeconds(intervalSeconds: number, failures: number): number {
  if (failures <= 0) return intervalSeconds;
  return Math.min(intervalSeconds * 2 ** Math.min(failures, 10), Math.max(MAX_BACKOFF_SECONDS, intervalSeconds));
}

export interface PollerRow {
  id: Id;
  orgId: Id;
  scope: 'integration' | 'automation';
  source: string;
  poller: string;
  automationId: Id | null;
  enabled: boolean;
  intervalSeconds: number;
  params: JsonObject;
  cursor: string | null;
  lastPolledAt: IsoDate | null;
  nextPollAt: IsoDate;
  lastError: string | null;
  failures: number;
  lastEventCount: number;
  lastEventAt: IsoDate | null;
}

export class PollersRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }

  async listForIntegration(orgId: Id, source: string): Promise<PollerRow[]> {
    return this.#db<PollerRow[]>`SELECT * FROM automation_pollers WHERE org_id = ${orgId} AND scope = 'integration' AND source = ${source} ORDER BY poller`;
  }

  async forAutomation(automationId: Id): Promise<PollerRow | null> {
    const [row] = await this.#db<PollerRow[]>`SELECT * FROM automation_pollers WHERE automation_id = ${automationId}`;
    return row ?? null;
  }

  async get(id: Id): Promise<PollerRow | null> {
    const [row] = await this.#db<PollerRow[]>`SELECT * FROM automation_pollers WHERE id = ${id}`;
    return row ?? null;
  }

  /** Integration-wide poller: enable/disable and set the interval (cursor is kept). */
  async upsertIntegration(input: { orgId: Id; source: string; poller: string; enabled: boolean; intervalSeconds: number }): Promise<PollerRow> {
    const [row] = await this.#db<PollerRow[]>`
      INSERT INTO automation_pollers (org_id, scope, source, poller, enabled, interval_seconds)
      VALUES (${input.orgId}, 'integration', ${input.source}, ${input.poller}, ${input.enabled}, ${input.intervalSeconds})
      ON CONFLICT (org_id, source, poller) WHERE scope = 'integration' DO UPDATE SET
        enabled = EXCLUDED.enabled,
        interval_seconds = EXCLUDED.interval_seconds,
        -- (re-)enabling polls right away; a changed interval applies from now
        next_poll_at = CASE WHEN automation_pollers.enabled THEN least(automation_pollers.next_poll_at, now() + make_interval(secs => EXCLUDED.interval_seconds)) ELSE now() END,
        failures = CASE WHEN EXCLUDED.enabled AND NOT automation_pollers.enabled THEN 0 ELSE automation_pollers.failures END
      RETURNING *`;
    return row!;
  }

  /** Poll trigger of an automation; a changed source/event/params resets the cursor (new baseline). */
  async upsertAutomation(input: { orgId: Id; automationId: Id; source: string; poller: string; enabled: boolean; intervalSeconds: number; params: JsonObject }): Promise<PollerRow> {
    const db = this.#db;
    const [row] = await db<PollerRow[]>`
      INSERT INTO automation_pollers (org_id, scope, source, poller, automation_id, enabled, interval_seconds, params)
      VALUES (${input.orgId}, 'automation', ${input.source}, ${input.poller}, ${input.automationId}, ${input.enabled}, ${input.intervalSeconds}, ${db.json(input.params as never)})
      ON CONFLICT (automation_id) WHERE scope = 'automation' DO UPDATE SET
        enabled = EXCLUDED.enabled,
        interval_seconds = EXCLUDED.interval_seconds,
        cursor = CASE WHEN automation_pollers.source = EXCLUDED.source AND automation_pollers.poller = EXCLUDED.poller AND automation_pollers.params = EXCLUDED.params
                      THEN automation_pollers.cursor ELSE NULL END,
        source = EXCLUDED.source,
        poller = EXCLUDED.poller,
        params = EXCLUDED.params,
        next_poll_at = CASE WHEN automation_pollers.enabled AND EXCLUDED.enabled THEN least(automation_pollers.next_poll_at, now() + make_interval(secs => EXCLUDED.interval_seconds)) ELSE now() END
      RETURNING *`;
    return row!;
  }

  async deleteForAutomation(automationId: Id): Promise<void> {
    await this.#db`DELETE FROM automation_pollers WHERE automation_id = ${automationId}`;
  }

  /**
   * Claim due pollers: their next poll is pushed out by a lease, so another tick / instance does
   * not poll them concurrently. The real next time is written when the poll finishes.
   */
  async claimDue(limit: number, leaseSeconds = 300): Promise<PollerRow[]> {
    return this.#db<PollerRow[]>`
      UPDATE automation_pollers SET next_poll_at = now() + make_interval(secs => ${leaseSeconds})
      WHERE id IN (
        SELECT id FROM automation_pollers WHERE enabled AND next_poll_at <= now()
        ORDER BY next_poll_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING *`;
  }

  async claim(id: Id, leaseSeconds = 300): Promise<PollerRow | null> {
    const [row] = await this.#db<PollerRow[]>`
      UPDATE automation_pollers SET next_poll_at = now() + make_interval(secs => ${leaseSeconds}) WHERE id = ${id} RETURNING *`;
    return row ?? null;
  }

  /**
   * PLQ-641 (D86): the module is off in the poller's org: no call to the app. The cursor is cleared,
   * so the first poll after it is on again only sets a new baseline (null cursor = emit nothing):
   * items from the time it was off are not replayed.
   */
  async skipOff(id: Id, intervalSeconds: number): Promise<void> {
    await this.#db`UPDATE automation_pollers SET cursor = NULL, next_poll_at = now() + make_interval(secs => ${intervalSeconds}) WHERE id = ${id}`;
  }

  async finish(
    id: Id,
    input: { ok: true; cursor: string | null; fired: number; intervalSeconds: number } | { ok: false; error: string; failures: number; intervalSeconds: number },
  ): Promise<PollerRow | null> {
    const [row] = input.ok
      ? await this.#db<PollerRow[]>`
          UPDATE automation_pollers SET cursor = ${input.cursor}, last_polled_at = now(), last_error = NULL, failures = 0,
            last_event_count = ${input.fired}, last_event_at = ${input.fired > 0 ? this.#db`now()` : this.#db`last_event_at`},
            next_poll_at = now() + make_interval(secs => ${input.intervalSeconds})
          WHERE id = ${id} RETURNING *`
      : await this.#db<PollerRow[]>`
          UPDATE automation_pollers SET last_polled_at = now(), last_error = ${input.error.slice(0, 1000)}, failures = ${input.failures},
            next_poll_at = now() + make_interval(secs => ${backoffSeconds(input.intervalSeconds, input.failures)})
          WHERE id = ${id} RETURNING *`;
    return row ?? null;
  }
}

/** Integration events delivered so far (by dedupe key); one automation run per event, whatever the channel. */
export class SeenEvents {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }

  /** Record a delivery. Returns null when new, else the channel that delivered it first. */
  async claim(orgId: Id, channel: string, key: string, via: 'webhook' | 'poll'): Promise<'webhook' | 'poll' | null> {
    const k = key.slice(0, 500);
    const [row] = await this.#db<{ via: 'webhook' | 'poll'; inserted: boolean }[]>`
      WITH ins AS (
        INSERT INTO automation_seen_events (org_id, channel, item_key, via) VALUES (${orgId}, ${channel}, ${k}, ${via})
        ON CONFLICT DO NOTHING RETURNING via
      )
      SELECT via, true AS inserted FROM ins
      UNION ALL
      SELECT via, false AS inserted FROM automation_seen_events WHERE org_id = ${orgId} AND channel = ${channel} AND item_key = ${k}
      LIMIT 1`;
    // no row at all: a concurrent delivery inserted it and is not visible to this statement yet
    if (!row) return via === 'poll' ? 'webhook' : 'poll';
    return row.inserted ? null : row.via;
  }

  async prune(days = SEEN_RETENTION_DAYS): Promise<number> {
    const res = await this.#db`DELETE FROM automation_seen_events WHERE seen_at < now() - make_interval(days => ${days})`;
    return res.count;
  }

  async recordWebhook(orgId: Id, slug: string, event: string): Promise<void> {
    await this.#db`
      INSERT INTO automation_integration_activity (org_id, slug, last_webhook_at, last_webhook_event, webhook_count)
      VALUES (${orgId}, ${slug}, now(), ${event}, 1)
      ON CONFLICT (org_id, slug) DO UPDATE SET last_webhook_at = now(), last_webhook_event = EXCLUDED.last_webhook_event,
        webhook_count = automation_integration_activity.webhook_count + 1`;
  }

  async webhookActivity(orgId: Id, slug: string): Promise<{ lastWebhookAt: IsoDate | null; lastWebhookEvent: string | null; webhookCount: number } | null> {
    const [row] = await this.#db<{ lastWebhookAt: IsoDate | null; lastWebhookEvent: string | null; webhookCount: number }[]>`
      SELECT last_webhook_at, last_webhook_event, webhook_count FROM automation_integration_activity WHERE org_id = ${orgId} AND slug = ${slug}`;
    return row ?? null;
  }
}

export function toPollState(
  row: PollerRow,
): AutomationPollState & { id: Id; source: string; poller: string; scope: PollerRow['scope']; enabled: boolean; intervalSeconds: number; lastEventCount: number; lastEventAt: IsoDate | null } {
  return {
    id: row.id,
    automationId: row.automationId ?? '',
    scope: row.scope,
    source: row.source,
    poller: row.poller,
    enabled: row.enabled,
    intervalSeconds: row.intervalSeconds,
    lastPolledAt: row.lastPolledAt,
    nextPollAt: row.enabled ? row.nextPollAt : null,
    cursor: row.cursor,
    lastError: row.lastError,
    failures: row.failures,
    lastEventCount: row.lastEventCount,
    lastEventAt: row.lastEventAt,
  };
}

export function toPollerStatus(row: PollerRow | undefined, id: string, def: AppPollerDef, intervalSeconds: number): PollerStatus {
  return {
    id,
    description: def.description,
    events: def.events,
    enabled: row?.enabled ?? false,
    intervalSeconds: row?.intervalSeconds ?? intervalSeconds,
    lastPolledAt: row?.lastPolledAt ?? null,
    nextPollAt: row?.enabled ? row.nextPollAt : null,
    lastError: row?.lastError ?? null,
    failures: row?.failures ?? 0,
    lastEventCount: row?.lastEventCount ?? 0,
    lastEventAt: row?.lastEventAt ?? null,
  };
}

/** Settings without secret fields (what templates in poll params may reference). */
export function publicSettings(settings: JsonObject, secretKeys: readonly string[]): JsonObject {
  const secret = new Set(secretKeys);
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(settings)) if (!secret.has(k)) out[k] = v;
  return out;
}

/**
 * Replace every secret setting value (and its URL-encoded form) in a message with "***"; poll
 * errors are stored and broadcast to the whole org.
 */
export function scrubSecrets(message: string, settings: JsonObject, secretKeys: readonly string[]): string {
  let out = message;
  for (const key of secretKeys) {
    const value = settings[key];
    if (typeof value !== 'string' || value.length < 4) continue;
    for (const form of new Set([value, encodeURIComponent(value)])) out = out.split(form).join('***');
  }
  return out;
}

export interface PollOutcome {
  ok: boolean;
  fired: number;
  skipped: number;
  error: string | null;
  state: ReturnType<typeof toPollState> | null;
}

/**
 * Runs due pollers: integration-wide ones feed every webhook automation of the app (same event
 * names and payloads as webhook deliveries), automation-scoped ones fire one poll trigger.
 * Events already delivered by the other channel (same `dedupeKey`) are dropped.
 */
export class PollManager {
  readonly #ctx: ModuleContext;
  readonly #repo: PollersRepo;
  readonly #seen: SeenEvents;
  readonly #integrations: Integrations;
  readonly #engine: AutomationEngine;
  readonly #automations: AutomationsRepo;
  readonly #abort = new AbortController();
  readonly #running = new Set<Id>();
  readonly #inflight = new Set<Promise<unknown>>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #lastPrune = 0;

  constructor(deps: { ctx: ModuleContext; repo: PollersRepo; seen: SeenEvents; integrations: Integrations; engine: AutomationEngine; automations: AutomationsRepo }) {
    this.#ctx = deps.ctx;
    this.#repo = deps.repo;
    this.#seen = deps.seen;
    this.#integrations = deps.integrations;
    this.#engine = deps.engine;
    this.#automations = deps.automations;
  }

  start(tickMs = 15_000): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.#track(this.tick()), tickMs);
    this.#timer.unref?.();
  }

  #track<T>(p: Promise<T>): Promise<T> {
    this.#inflight.add(p);
    void p.finally(() => this.#inflight.delete(p)).catch(() => {});
    return p;
  }

  /** Poll everything that is due (also used by tests). */
  async tick(): Promise<PollOutcome[]> {
    const out: PollOutcome[] = [];
    try {
      const due = await this.#repo.claimDue(20);
      for (const row of due) out.push(await this.#pollRow(row));
      if (Date.now() - this.#lastPrune > 3600_000) {
        this.#lastPrune = Date.now();
        await this.#seen.prune();
      }
    } catch (err) {
      this.#ctx.log.warn({ err }, 'poll tick failed');
    }
    return out;
  }

  /** Poll one job now ("Check now"). */
  async pollNow(id: Id): Promise<PollOutcome> {
    const row = await this.#repo.claim(id);
    if (!row) return { ok: false, fired: 0, skipped: 0, error: 'Polling job not found', state: null };
    return this.#pollRow(row);
  }

  /** Keep the poll job of an automation in line with its trigger. */
  async syncAutomation(automation: AutomationDef): Promise<void> {
    const trigger = automation.trigger;
    if (trigger.kind !== 'poll') {
      await this.#repo.deleteForAutomation(automation.id);
      return;
    }
    await this.#repo.upsertAutomation({
      orgId: automation.orgId,
      automationId: automation.id,
      source: trigger.source,
      poller: trigger.event,
      enabled: automation.enabled,
      intervalSeconds: clampInterval(trigger.intervalSeconds),
      params: trigger.params ?? {},
    });
  }

  async #pollRow(row: PollerRow): Promise<PollOutcome> {
    if (this.#running.has(row.id)) return { ok: false, fired: 0, skipped: 0, error: 'Polling is already running', state: null };
    this.#running.add(row.id);
    try {
      if ((await this.#ctx.services.optional('modules')?.isEnabled(row.orgId, 'automations')) === false) {
        await this.#repo.skipOff(row.id, row.intervalSeconds);
        return { ok: false, fired: 0, skipped: 0, error: null, state: null };
      }
      return await this.#poll(row);
    } finally {
      this.#running.delete(row.id);
    }
  }

  async #poll(row: PollerRow): Promise<PollOutcome> {
    const fail = async (error: string): Promise<PollOutcome> => {
      const updated = await this.#repo.finish(row.id, { ok: false, error, failures: row.failures + 1, intervalSeconds: row.intervalSeconds });
      if (updated) await this.#emitState(updated);
      return { ok: false, fired: 0, skipped: 0, error, state: updated ? toPollState(updated) : null };
    };
    let automation: AutomationDef | null = null;
    if (row.scope === 'automation') {
      automation = row.automationId ? await this.#automations.get(row.automationId) : null;
      if (!automation || automation.trigger.kind !== 'poll' || !automation.enabled) return fail('The automation is turned off or no longer polls the integration');
    }
    const loaded = await this.#integrations.load(row.orgId, row.source);
    if (!loaded) return fail(`Integration "${row.source}" is not configured or is turned off`);
    const found = row.scope === 'integration' ? (pollersOf(loaded.plugin)[row.poller] ? { id: row.poller, def: pollersOf(loaded.plugin)[row.poller]! } : null) : pollerFor(loaded.plugin, row.poller);
    if (!found) return fail(`The installed version of the app "${row.source}" does not support polling (${row.poller}); update it in the Marketplace`);
    // templates see only non-secret settings (a member must never read the org token through params)
    const params = (renderDeep(row.params ?? {}, { settings: publicSettings(loaded.ctx.settings as JsonObject, loaded.secretKeys) }) ?? {}) as Record<string, unknown>;
    const scrub = (message: string) => scrubSecrets(message, loaded.ctx.settings as JsonObject, loaded.secretKeys);
    if (found.def.paramsSchema) {
      const checked = found.def.paramsSchema.safeParse(params);
      if (!checked.success) return fail(scrub(`Invalid polling parameters: ${checked.error.issues.map((i) => `${i.path.join('.') || 'params'}: ${i.message}`).join('; ')}`));
    }

    let result: { events: WebhookEvent[]; cursor: string | null };
    try {
      result = await found.def.poll(loaded.ctx, { cursor: row.cursor, params, signal: this.#abort.signal });
    } catch (err) {
      return fail(scrub((err as Error)?.message || String(err)));
    }

    let fired = 0;
    let skipped = 0;
    for (const ev of result.events) {
      try {
        const payload = await this.#integrations.withProject(row.orgId, row.source, ev.payload);
        const itemKey = typeof payload['dedupeKey'] === 'string' && payload['dedupeKey'] ? payload['dedupeKey'] : null;
        if (row.scope === 'integration') {
          if (itemKey && (await this.#seen.claim(row.orgId, row.source, itemKey, 'poll'))) {
            skipped++;
            continue;
          }
          await this.#engine.emitTrigger({ orgId: row.orgId, kind: 'webhook', source: row.source, event: ev.event, payload, ...(itemKey ? { idempotencyKey: itemKey } : {}) }, { via: 'poll' });
          fired++;
        } else if (automation && automation.trigger.kind === 'poll') {
          const trigger: PollTrigger = automation.trigger;
          if (!matchesEventName(trigger.event, ev.event)) continue;
          const key = trigger.dedupeKey ? renderTemplate(trigger.dedupeKey, { ...payload, item: payload, payload }).trim() : itemKey;
          if (key && (await this.#seen.claim(row.orgId, `automation:${automation.id}`, key, 'poll'))) {
            skipped++;
            continue;
          }
          if (await this.#engine.firePoll(automation, ev.event, row.source, payload, key)) fired++;
        }
      } catch (err) {
        this.#ctx.log.warn({ err, poller: row.id, event: ev.event }, 'polled event failed');
      }
    }
    const updated = await this.#repo.finish(row.id, { ok: true, cursor: result.cursor, fired, intervalSeconds: row.intervalSeconds });
    if (updated) await this.#emitState(updated);
    if (fired || skipped) this.#ctx.log.info({ poller: row.id, source: row.source, fired, skipped }, 'integration polled');
    return { ok: true, fired, skipped, error: null, state: updated ? toPollState(updated) : null };
  }

  async #emitState(row: PollerRow): Promise<void> {
    await this.#ctx.bus.emit('automation.poll.updated', { orgId: row.orgId, state: toPollState(row) }, { audience: { org: row.orgId } });
  }

  async idle(): Promise<void> {
    while (this.#inflight.size) await Promise.allSettled([...this.#inflight]);
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#abort.abort(new Error('The server is shutting down'));
    await Promise.race([this.idle(), new Promise((r) => setTimeout(r, 3000).unref())]);
  }
}
