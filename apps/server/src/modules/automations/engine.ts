import { agentServerMode, renderServerMessage, sm } from '../../sdk.ts';
import { actionProvenance, automationRunProvenance } from './provenance.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Actor, CreateTaskInput, EmitTriggerInput, HiveEventType, Id, Json, JsonObject, RunnerHold, RunProvenance, Task, TaskSourceKind } from '@hive/contracts';
import { describeRunnerHold, expiredRunnerHold, isUnattendedProvenance, unattendedRunnerOf } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { INTERNAL_EVENTS } from './catalog.ts';
import { matchesEventName, matchesFilter } from './filter.ts';
import { catchUpPolicy, missedTicks, ticksToRun } from './catchup.ts';
import type { SeenEvents } from './polling.ts';
import type { AutomationsRepo, RunsRepo } from './repo.ts';
import { slotOf } from './schedule.ts';
import { getPath, renderDeep, renderTemplate } from './template.ts';
import type { AutomationActionDef, AutomationDef, AutomationRunRecord, AutomationRunStatus, RunStep, RunTriggerKind } from './types.ts';

/** Marker an agent answers with when there is nothing new to report. */
export const NO_CHANGES_MARKER = '[[brak-zmian]]';
const NO_CHANGES_RE = /\[\[\s*(brak[\s_-]*zmian|no[\s_-]*updates?|no[\s_-]*changes|silent)\s*\]\]/gi;

export const NO_CHANGES_HINT =
  `\n\n---\nThis task was started by a Hive5 automation. If there is nothing new or worth reporting, ` + `reply with only the marker ${NO_CHANGES_MARKER}; then nobody gets a notification.`;

/** True when an agent answer means "nothing to report". */
export function isNoChangesResult(result: string | null | undefined, customMarker?: string): boolean {
  if (!result || !result.trim()) return true;
  if (customMarker && result.trim().toLowerCase().startsWith(customMarker.trim().toLowerCase())) return true;
  NO_CHANGES_RE.lastIndex = 0;
  if (!NO_CHANGES_RE.test(result)) return false;
  const rest = result
    .replace(NO_CHANGES_RE, '')
    .replace(/[\s.!…-]+/g, ' ')
    .trim();
  return rest.length <= 80;
}

/**
 * PLQ-574 (D60, b2 with b1): does this start need the owner's runner? Only an automatic start
 * (schedule, webhook, poll, event, or no owner authority) of an automation that runs an agent.
 */
export function needsUnattendedRunner(automation: Pick<AutomationDef, 'actions'>, provenance: RunProvenance | null): boolean {
  return automation.actions.some((a) => a.kind === 'run_agent') && isUnattendedProvenance(provenance);
}

/** Events never used as triggers (too chatty or would loop). */
const IGNORED_EVENTS = new Set<string>(['presence.changed', 'notification', 'chat.message.streaming', 'chat.unread.changed', 'chat.reaction.changed', 'agent.run.event', 'user.settings.changed']);

/**
 * The only internal events that may trigger automations. User-scoped events (private memories,
 * user settings …) are never deliverable; payloads of the rest are checked against what the
 * automation's owner may read (see #ownerMayRead).
 */
export const TRIGGERABLE_EVENTS: ReadonlySet<string> = new Set(INTERNAL_EVENTS.map((e) => e.event));

const MAX_CHAIN_DEPTH = 3;
const MAX_TEXT = 4000;

interface Chain {
  automationIds: Id[];
}

class StepNoChanges extends Error {
  readonly output: JsonObject;
  constructor(output: JsonObject) {
    super('no changes');
    this.output = output;
  }
}

function truncate(text: string, max = MAX_TEXT): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function isUuid(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/** Make an arbitrary value JSON-safe (drops functions/undefined, caps depth). */
function toJson(value: unknown, depth = 0): Json {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.length > 20_000 ? `${value.slice(0, 20_000)}…` : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth > 8) return null;
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => toJson(v, depth + 1));
  if (typeof value === 'object') {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined && typeof v !== 'function') out[k] = toJson(v, depth + 1);
    return out;
  }
  return null;
}

/** Org-wide run events carry no payload/outputs (only the owner and admins may read those via the API). */
export function redactRun(run: AutomationRunRecord): AutomationRunRecord {
  return { ...run, triggerPayload: {}, output: null, steps: run.steps.map((st) => ({ ...st, output: null })) };
}

function localDate(tz: string): string {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export interface StartOptions {
  triggerKind: RunTriggerKind;
  triggerEvent: string | null;
  source?: string | null;
  payload: JsonObject;
  /** manual runs ignore de-duplication */
  skipDedupe?: boolean;
  actingUserId?: Id;
  /** explicit run de-duplication key (poll item key) */
  dedupeKey?: string | null;
}

/** Comment added to a reused task when its event happens again. */
function recurrenceComment(automation: AutomationDef, vars: JsonObject): string {
  const event = getPath(vars, 'trigger.event');
  const url = getPath(vars, 'payload.external.url');
  return [
    `The event happened again (automation "${automation.name}"${typeof event === 'string' && event ? `, ${event}` : ''}); added to this task instead of creating a new one.`,
    typeof url === 'string' && url ? `Source: ${url}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Executes automations: matching triggers, de-duplication, the action pipeline, run history,
 * "no changes" handling and notifications.
 */
export class AutomationEngine {
  readonly #ctx: ModuleContext;
  readonly #repo: AutomationsRepo;
  readonly #runs: RunsRepo;
  readonly #chain = new AsyncLocalStorage<Chain>();
  readonly #inflight = new Set<Promise<unknown>>();
  readonly #runningScheduled = new Set<Id>();
  /** run id → its execution (catch-up `all` waits for each run before the next) */
  readonly #runPromises = new Map<Id, Promise<unknown>>();
  readonly #catchingUp = new Set<Id>();
  readonly #abort = new AbortController();
  #seen: SeenEvents | null = null;
  #eventPatterns: string[] | null = null;
  #closed = false;

  constructor(ctx: ModuleContext, repo: AutomationsRepo, runs: RunsRepo, seen?: SeenEvents) {
    this.#ctx = ctx;
    this.#repo = repo;
    this.#runs = runs;
    this.#seen = seen ?? null;
  }

  // ---------------------------------------------------------------------------------------------
  // Trigger entry points
  // ---------------------------------------------------------------------------------------------

  /**
   * Webhook (from app plugins), polled integration event (`via: 'poll'`, already de-duplicated by
   * the poller) or explicit internal event. Returns started run ids.
   */
  async emitTrigger(input: EmitTriggerInput, opts: { via?: 'webhook' | 'poll' } = {}): Promise<{ runIds: Id[] }> {
    if (this.#closed) return { runIds: [] };
    const source = input.kind === 'webhook' ? (input.source ?? '') : null;
    if (input.kind === 'webhook' && source && opts.via !== 'poll' && this.#seen) {
      await this.#seen.recordWebhook(input.orgId, source, input.event).catch((err) => this.#ctx.log.warn({ err }, 'webhook activity not recorded'));
      const key = input.idempotencyKey ?? (typeof input.payload['dedupeKey'] === 'string' ? input.payload['dedupeKey'] : '');
      if (key) {
        // the poller delivered this event already → do not run the automations a second time
        const first = await this.#seen.claim(input.orgId, source, key, 'webhook').catch(() => null);
        if (first === 'poll') {
          this.#ctx.log.info({ source, event: input.event, key }, 'webhook event already delivered by polling');
          return { runIds: [] };
        }
      }
    }
    const candidates = await this.#repo.listCandidates(input.orgId, input.kind, source);
    const runIds: Id[] = [];
    for (const automation of candidates) {
      const trigger = automation.trigger;
      if (trigger.kind === 'schedule') continue;
      if (!matchesEventName(trigger.event, input.event)) continue;
      if (!this.#projectMatches(automation, input.payload)) continue;
      if (!matchesFilter(trigger.filter, input.payload)) continue;
      if (this.#inChain(automation.id)) continue;
      const runId = await this.start(automation, {
        triggerKind: input.kind,
        triggerEvent: input.event,
        source,
        payload: input.payload,
      });
      if (runId) runIds.push(runId);
    }
    return { runIds };
  }

  /** bus.onAny listener → event-triggered automations. */
  async onBusEvent(type: HiveEventType, payload: unknown): Promise<void> {
    if (this.#closed || IGNORED_EVENTS.has(type) || type.startsWith('automation.') || !TRIGGERABLE_EVENTS.has(type)) return;
    const patterns = await this.#patterns();
    if (!patterns.some((p) => matchesEventName(p, type))) return;
    const chain = this.#chain.getStore();
    if (chain && chain.automationIds.length >= MAX_CHAIN_DEPTH) return;
    // By default only messages written by people trigger automations (agents/system replies would loop).
    const orgId = await this.#resolveOrg(payload);
    if (!orgId) {
      this.#ctx.log.debug({ type }, 'event without resolvable org; automations skipped');
      return;
    }
    const json = (toJson(payload) ?? {}) as JsonObject;
    const projectId = this.#projectOf(json);
    const enriched: JsonObject = { ...json, ...(projectId && !json['projectId'] ? { projectId } : {}), orgId };
    const candidates = await this.#repo.listCandidates(orgId, 'event', null);
    for (const automation of candidates) {
      const trigger = automation.trigger;
      // exact names only: wildcards ("*", "chat.*") from older definitions never match
      if (trigger.kind !== 'event' || trigger.event !== type) continue;
      if (type === 'chat.message.created' && !this.#filterMentions(trigger.filter, 'message.author') && getPath(json, 'message.author.kind') !== 'user') continue;
      if (!this.#projectMatches(automation, enriched)) continue;
      if (!(await this.#ownerMayRead(automation, type, json))) continue;
      if (!matchesFilter(trigger.filter, enriched)) continue;
      if (this.#inChain(automation.id)) continue;
      await this.start(automation, { triggerKind: 'event', triggerEvent: type, payload: enriched });
    }
  }

  /** Scheduler tick. */
  async fireSchedule(automationId: Id, slot: Date): Promise<Id | null> {
    if (this.#closed) return null;
    if (this.#runningScheduled.has(automationId) || this.#catchingUp.has(automationId)) {
      // claimed anyway: a tick skipped on purpose is not "missed" for the catch-up
      await this.#repo.claimSlot(automationId, slot);
      this.#ctx.log.info({ automationId }, 'previous scheduled run still running; tick skipped');
      return null;
    }
    if (!(await this.#repo.claimSlot(automationId, slot))) return null;
    const automation = await this.#repo.get(automationId);
    if (!automation || !automation.enabled || automation.trigger.kind !== 'schedule') return null;
    return this.start(automation, { triggerKind: 'schedule', triggerEvent: null, payload: { scheduledAt: slot.toISOString() } });
  }

  /**
   * Run ticks of a schedule missed while the server was down / asleep, per its catch-up policy
   * (`skip` / `once` (default) / `all`). Idempotent: every handled tick is claimed in the DB.
   */
  async catchUp(automationId: Id, now: Date = new Date()): Promise<{ missed: number; runIds: Id[] }> {
    if (this.#closed || this.#catchingUp.has(automationId) || this.#runningScheduled.has(automationId)) return { missed: 0, runIds: [] };
    const automation = await this.#repo.get(automationId);
    if (!automation || !automation.enabled || automation.trigger.kind !== 'schedule') return { missed: 0, runIds: [] };
    const anchor = await this.#repo.scheduleAnchor(automationId);
    if (!anchor) return { missed: 0, runIds: [] };
    const trigger = automation.trigger;
    const missed = missedTicks(trigger, anchor, now);
    if (missed.total === 0) return { missed: 0, runIds: [] };
    const policy = catchUpPolicy(trigger);
    const toRun = ticksToRun(policy, missed);
    const latest = slotOf(missed.slots.at(-1)!);
    this.#catchingUp.add(automationId);
    const runIds: Id[] = [];
    try {
      if (toRun.length === 0) {
        await this.#repo.claimSlot(automationId, latest);
        this.#ctx.log.info({ automationId, missed: missed.total }, 'missed schedule ticks skipped (catch-up: skip)');
        return { missed: missed.total, runIds };
      }
      for (const [i, tick] of toRun.entries()) {
        if (this.#closed) break;
        const slot = slotOf(tick);
        if (!(await this.#repo.claimSlot(automationId, slot))) continue; // another instance / tick handled it
        const runId = await this.start(automation, {
          triggerKind: 'schedule',
          triggerEvent: null,
          payload: {
            scheduledAt: tick.toISOString(),
            catchUp: { policy, missed: missed.total, index: i + 1, of: toRun.length, firstMissedAt: missed.slots[0]!.toISOString() },
          },
        });
        if (!runId) continue;
        runIds.push(runId);
        // one after another: each run sees the results of the previous one
        await this.waitForRun(runId);
      }
      // everything up to the latest missed tick is handled (including ticks beyond the `all` cap)
      await this.#repo.claimSlot(automationId, latest);
      this.#ctx.log.info({ automationId, missed: missed.total, policy, runs: runIds.length }, 'missed schedule ticks caught up');
      return { missed: missed.total, runIds };
    } finally {
      this.#catchingUp.delete(automationId);
    }
  }

  /** Catch up every enabled schedule (boot + watchdog). */
  async catchUpAll(now: Date = new Date()): Promise<number> {
    let runs = 0;
    for (const automation of await this.#repo.listEnabledSchedules()) {
      try {
        runs += (await this.catchUp(automation.id, now)).runIds.length;
      } catch (err) {
        this.#ctx.log.warn({ err, automationId: automation.id }, 'schedule catch-up failed');
      }
    }
    return runs;
  }

  /** Poll trigger: one new item of the app's poller (already de-duplicated by the poller). */
  async firePoll(automation: AutomationDef, event: string, source: string, payload: JsonObject, key: string | null): Promise<Id | null> {
    if (this.#closed || automation.trigger.kind !== 'poll') return null;
    if (!this.#projectMatches(automation, payload)) return null;
    if (!matchesFilter(automation.trigger.filter, payload)) return null;
    return this.start(automation, { triggerKind: 'poll', triggerEvent: event, source, payload, ...(key ? { dedupeKey: key } : {}) });
  }

  /** Resolves when the run has finished executing (immediately for unknown / finished runs). */
  async waitForRun(runId: Id): Promise<void> {
    await this.#runPromises.get(runId)?.catch(() => {});
  }

  invalidateEventCache(): void {
    this.#eventPatterns = null;
  }

  // ---------------------------------------------------------------------------------------------
  // Runs
  // ---------------------------------------------------------------------------------------------

  /** Create a run and execute it in the background. Returns the run id (null when skipped). */
  async start(automation: AutomationDef, opts: StartOptions): Promise<Id | null> {
    const vars = this.#vars(automation, opts);
    let dedupeKey: string | null = null;
    if (!opts.skipDedupe) {
      // run-level: the same delivery never runs twice. A create_task `dedupeKey` is task-level
      // instead (an open task with the key is reused, a closed one gets a successor).
      const fromTemplate = automation.dedupeKey ? renderTemplate(automation.dedupeKey, vars).trim() : '';
      const fromPayload = typeof opts.payload['dedupeKey'] === 'string' ? opts.payload['dedupeKey'] : '';
      dedupeKey = (fromTemplate || opts.dedupeKey || fromPayload).slice(0, 500) || null;
    }
    const base = {
      automationId: automation.id,
      orgId: automation.orgId,
      triggerKind: opts.triggerKind,
      triggerEvent: opts.triggerEvent,
      payload: opts.payload,
      // v3 (PLAN §15.1 p.3b): why the run exists, and whether it acts with the owner's authority
      provenance: automationRunProvenance(automation, opts),
    };
    // PLQ-574 (D60, b2 with b1): an automatic start of an agent action runs on the owner's device
    const unattended = needsUnattendedRunner(automation, base.provenance);
    if (unattended && opts.triggerKind === 'schedule') {
      // a1: a missed occurrence folds into the run that already waits for the device
      const waiting = await this.#runs.waitingOf(automation.id);
      const folded = waiting ? await this.#runs.foldInto(waiting.id) : null;
      if (folded) {
        await this.#ctx.bus.emit('automation.run.finished', { run: redactRun(folded) }, { audience: { org: automation.orgId } });
        return folded.id;
      }
    }
    let run: AutomationRunRecord;
    if (dedupeKey) {
      const res = await this.#runs.startDeduped({ ...base, dedupeKey });
      run = res.run;
      if (res.duplicate) {
        await this.#afterRun(automation, run);
        return run.id;
      }
    } else {
      run = await this.#runs.start({ ...base, dedupeKey: null });
    }

    await this.#ctx.bus.emit('automation.run.started', { run: redactRun(run) }, { audience: { org: automation.orgId } });
    let runnerTarget: string | null = null;
    if (unattended) {
      const placed = await this.#placeUnattended(automation);
      if (placed.kind === 'hold') {
        await this.#holdRun(automation, run, placed.hold);
        return run.id;
      }
      runnerTarget = placed.runnerTarget;
    }
    this.#launch(automation, run, vars, opts, runnerTarget);
    return run.id;
  }

  /** Execute a created run in the background (its runner is already decided). */
  #launch(automation: AutomationDef, run: AutomationRunRecord, vars: JsonObject, opts: StartOptions, runnerTarget: string | null): void {
    if (opts.triggerKind === 'schedule') this.#runningScheduled.add(automation.id);
    const parent = this.#chain.getStore();
    const chain: Chain = { automationIds: [...(parent?.automationIds ?? []), automation.id] };
    const p = this.#chain
      .run(chain, () => this.#execute(automation, run, vars, opts, runnerTarget))
      .catch((err) => this.#ctx.log.error({ err, automationId: automation.id, runId: run.id }, 'automation run crashed'))
      .finally(() => {
        this.#inflight.delete(p);
        this.#runPromises.delete(run.id);
        if (opts.triggerKind === 'schedule') this.#runningScheduled.delete(automation.id);
      });
    this.#inflight.add(p);
    this.#runPromises.set(run.id, p);
  }

  // ---------------------------------------------------------------------------------------------
  // PLQ-574 (D60, b2 with b1, a1): automatic starts on the owner's device
  // ---------------------------------------------------------------------------------------------

  /** The owner's runner for an automatic start (`resolveRunRunner` through `unattendedRunnerOf`). */
  async #placeUnattended(automation: AutomationDef): Promise<ReturnType<typeof unattendedRunnerOf>> {
    const runners = this.#ctx.services.optional('runners');
    const devices = runners?.runRunnerDevices ? await runners.runRunnerDevices(automation.ownerId, automation.orgId) : null;
    const preferredDeviceId = runners?.preferredDeviceOf ? await runners.preferredDeviceOf(automation.ownerId, automation.orgId) : null;
    return unattendedRunnerOf({ payerUserId: automation.ownerId, runWhere: automation.runWhere, devices, preferredDeviceId, serverMode: agentServerMode(this.#ctx.config) });
  }

  /** Park a run without a runner: `waiting` (nothing executed yet) or `blocked` (owner told on the Notice Island). */
  async #holdRun(automation: AutomationDef, run: AutomationRunRecord, hold: RunnerHold): Promise<void> {
    const held = await this.#runs.hold(run.id, hold, describeRunnerHold(hold));
    this.#ctx.log.info({ automationId: automation.id, runId: run.id, hold }, "automatic start waits for the owner's device");
    await this.#afterRun(automation, held);
    if (hold.state === 'blocked') await this.#notifyNoRunner(automation, hold);
  }

  async #notifyNoRunner(automation: AutomationDef, hold: RunnerHold): Promise<void> {
    if (hold.state !== 'blocked') return;
    const locale = await this.#ctx.identity.localeOf(automation.ownerId);
    await this.#ctx.bus.emit(
      'notification',
      {
        notification: {
          id: crypto.randomUUID(),
          // waiting for the owner (add a device, hand it off, "Where to run"): the Notice Island keeps it
          kind: 'approval',
          title: renderServerMessage(locale, sm('notify.automationNoRunner', { name: automation.name })),
          body: renderServerMessage(locale, sm(`runnerHold.${hold.reason}`)),
          link: `/automations/${automation.id}`,
          createdAt: new Date().toISOString(),
        },
      },
      { audience: { users: [automation.ownerId] } },
    );
  }

  /**
   * A device of `ownerId` came online: their waiting runs in the org (for this device, or for any
   * of theirs) are placed again; the device now reports its sandbox and network restriction (b1).
   */
  async resumeWaiting(device: { id: Id; ownerId: Id; orgId: Id }): Promise<number> {
    if (this.#closed) return 0;
    let started = 0;
    for (const waiting of await this.#runs.waiting({ orgId: device.orgId, ownerId: device.ownerId })) {
      const hold = waiting.runnerHold;
      if (!hold || hold.state !== 'waiting' || (!hold.anyDevice && hold.deviceId !== device.id)) continue;
      const automation = await this.#repo.get(waiting.automationId);
      if (!automation) continue;
      const placed = await this.#placeUnattended(automation);
      if (placed.kind === 'hold') {
        // still waiting (keeps the first deadline), or now blocked (e.g. the device has no sandbox)
        if (placed.hold.state === 'blocked') await this.#holdRun(automation, waiting, placed.hold);
        continue;
      }
      const run = await this.#runs.unhold(waiting.id);
      if (!run) continue; // another instance / event took it
      const opts: StartOptions = {
        triggerKind: run.triggerKind,
        triggerEvent: run.triggerEvent,
        source: automation.trigger.kind === 'webhook' || automation.trigger.kind === 'poll' ? automation.trigger.source : null,
        payload: run.triggerPayload,
      };
      await this.#ctx.bus.emit('automation.run.started', { run: redactRun(run) }, { audience: { org: automation.orgId } });
      this.#launch(automation, run, this.#vars(automation, opts), opts, placed.runnerTarget);
      started++;
    }
    return started;
  }

  /** Waits past their deadline (24 h) become `blocked` (`timeout`) and the owner is told (a1). */
  async expireWaiting(now: Date = new Date()): Promise<number> {
    let expired = 0;
    for (const waiting of await this.#runs.waiting()) {
      const blocked = expiredRunnerHold(waiting.runnerHold ?? null, now);
      if (!blocked) continue;
      const automation = await this.#repo.get(waiting.automationId);
      if (!automation) continue;
      await this.#holdRun(automation, waiting, blocked);
      expired++;
    }
    return expired;
  }

  async #execute(automation: AutomationDef, run: AutomationRunRecord, vars: JsonObject, opts: StartOptions, runnerTarget: string | null): Promise<void> {
    const steps: RunStep[] = [];
    let status: Exclude<AutomationRunStatus, 'running'> = 'succeeded';
    let error: string | null = null;
    const outputs: Json[] = [];
    // {{actions.0.…}} and {{actions.<id>.…}}
    const byKey: JsonObject = {};
    vars['actions'] = byKey;
    const record = (index: number, action: AutomationActionDef, output: JsonObject) => {
      outputs.push(output);
      byKey[String(index)] = output;
      if (action.id) byKey[action.id] = output;
    };

    const role = await this.#ctx.identity.getOrgRole(automation.ownerId, automation.orgId);
    if (!role) {
      status = 'failed';
      error = 'The automation owner is no longer a member of the organization; choose a new owner';
    }

    for (const [index, action] of automation.actions.entries()) {
      const startedAt = new Date().toISOString();
      if (status !== 'succeeded') {
        steps.push({ index, kind: action.kind, status: 'skipped', output: null, error: null, startedAt, finishedAt: startedAt });
        continue;
      }
      try {
        const output = await this.#runAction(automation, run, action, vars, runnerTarget);
        record(index, action, output);
        if (output['task'] && typeof output['task'] === 'object') vars['task'] = output['task'];
        steps.push({ index, kind: action.kind, status: 'succeeded', output, error: null, startedAt, finishedAt: new Date().toISOString() });
      } catch (err) {
        const finishedAt = new Date().toISOString();
        if (err instanceof StepNoChanges) {
          record(index, action, err.output);
          steps.push({ index, kind: action.kind, status: 'no_changes', output: err.output, error: null, startedAt, finishedAt });
          status = 'no_changes';
        } else {
          const message = (err as Error)?.message || String(err);
          steps.push({ index, kind: action.kind, status: 'failed', output: null, error: message, startedAt, finishedAt });
          status = 'failed';
          error = `Action ${index + 1} (${action.kind}): ${message}`;
        }
      }
    }

    const output: JsonObject = { steps: steps.length, results: outputs };
    let finished = await this.#runs.finish(run.id, { status, steps, output, error });

    // Collapse consecutive scheduled "no changes" runs into one history row.
    if (status === 'no_changes' && opts.triggerKind === 'schedule') {
      const [previous] = await this.#ctx.db<{ id: Id; status: string; triggerKind: string }[]>`
        SELECT id, status, trigger_kind FROM automation_runs
        WHERE automation_id = ${automation.id} AND id <> ${run.id} ORDER BY started_at DESC LIMIT 1`;
      if (previous && previous.status === 'no_changes' && previous.triggerKind === 'schedule') {
        await this.#runs.deleteRun(run.id);
        finished = await this.#runs.bumpRepeat(previous.id);
      }
    }
    await this.#afterRun(automation, finished);
  }

  async #afterRun(automation: AutomationDef, run: AutomationRunRecord): Promise<void> {
    const status = run.status === 'running' ? 'succeeded' : run.status;
    const updated = await this.#repo.markRun(automation.id, status);
    await this.#ctx.bus.emit('automation.run.finished', { run: redactRun(run) }, { audience: { org: automation.orgId } });
    if (updated) await this.#ctx.bus.emit('automation.updated', { automation: updated }, { audience: { org: automation.orgId } });
    if (run.status === 'failed') {
      // PLQ-485 (D42): in the owner's language
      const locale = await this.#ctx.identity.localeOf(automation.ownerId);
      await this.#ctx.bus.emit(
        'notification',
        {
          notification: {
            id: run.id,
            kind: 'system',
            title: renderServerMessage(locale, sm('notify.automationFailed', { name: automation.name })),
            body: truncate(run.error ?? renderServerMessage(locale, sm('notify.unknownError')), 300),
            link: `/automations/${automation.id}`,
            createdAt: new Date().toISOString(),
          },
        },
        { audience: { users: [automation.ownerId] } },
      );
    }
    void this.#runs.prune(automation.id).catch(() => {});
  }

  // ---------------------------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------------------------

  async #runAction(automation: AutomationDef, run: AutomationRunRecord, action: AutomationActionDef, vars: JsonObject, unattendedRunner: string | null): Promise<JsonObject> {
    const owner: Actor = { kind: 'user', id: automation.ownerId };
    const services = this.#ctx.services;
    switch (action.kind) {
      case 'run_agent': {
        const agents = services.agents;
        let agentId = action.agentId;
        if (!agentId && action.agentSlug) {
          const agent = await agents.getAgentBySlug(automation.orgId, action.agentSlug);
          if (!agent) throw new Error(`Agent "${action.agentSlug}" not found; install it from the Marketplace`);
          agentId = agent.id;
        }
        const agent = await agents.getAgent(agentId);
        if (!agent || agent.orgId !== automation.orgId) throw new Error('The agent does not exist in this organization');
        const instruction = renderTemplate(action.instruction, vars);
        const payloadText = truncate(JSON.stringify(vars['payload'] ?? {}, null, 2), 8000);
        const prompt = `${instruction}\n\n<trigger_data>\n${payloadText}\n</trigger_data>` + NO_CHANGES_HINT;
        const projectId = typeof vars['projectId'] === 'string' && vars['projectId'] ? vars['projectId'] : undefined;
        const taskId = typeof getPath(vars, 'task.id') === 'string' ? (getPath(vars, 'task.id') as string) : undefined;
        // webhook / event / third-person runs: no owner authority (D5). PLQ-574 (D60): an automatic
        // start runs on the owner's device placed at the run's start ("Where to run", b1)
        const provenance = actionProvenance(automation.id, run);
        // D65: an action names no device; a start by hand runs on the owner's preferred device (D60 d1)
        const runnerTarget = unattendedRunner;
        // PLQ-457 (D36): the repository the webhook named (GitHub repo / Sentry project) is the run's repository
        const repoId = await this.#repoOf(automation.orgId, projectId, vars);
        const handle = await agents.runAgent(agentId, {
          prompt,
          actingUserId: automation.ownerId,
          ...(runnerTarget ? { runnerTarget } : {}),
          context: {
            automationId: automation.id,
            automationRunId: run.id,
            provenance,
            ...(projectId ? { projectId } : {}),
            ...(repoId ? { repoId } : {}),
            ...(taskId ? { taskId } : {}),
            ...(action.postToChannelId && isUuid(action.postToChannelId) ? { channelId: action.postToChannelId } : {}),
          },
          signal: this.#abort.signal,
        });
        if (action.wait === false) return { agentRunId: handle.runId, agentId, status: 'started' };
        const done = await handle.done;
        if (done.status !== 'succeeded') throw new Error(done.error ?? `The agent ended with the status ${done.status}`);
        const result = done.result ?? '';
        const base: JsonObject = { agentRunId: done.runId, agentId, agentName: agent.name, status: done.status, result: truncate(result) };
        if (isNoChangesResult(result, action.noChangesMarker)) throw new StepNoChanges({ ...base, noChanges: true });
        const replyChannel = action.postToChannelId ? renderTemplate(action.postToChannelId, vars).trim() : '';
        if (isUuid(replyChannel)) {
          const message = await services.chat.postMessage({
            channelId: replyChannel,
            author: { kind: 'agent', id: agentId },
            body: result,
            orgId: automation.orgId,
            onBehalfOf: automation.ownerId,
            metadata: { automationId: automation.id, automationRunId: run.id },
          });
          base['messageId'] = message.id;
        }
        return base;
      }

      case 'run_workflow': {
        const workflows = services.workflows;
        let workflowId = action.workflowId;
        if (!workflowId && action.workflowSlug) {
          const wf = await workflows.getDefinitionBySlug(automation.orgId, action.workflowSlug);
          if (!wf) throw new Error(`Workflow "${action.workflowSlug}" not found; install it from the Marketplace`);
          workflowId = wf.id;
        }
        const renderedTask = action.taskId ? renderTemplate(action.taskId, vars).trim() : '';
        const taskId = renderedTask || (typeof getPath(vars, 'task.id') === 'string' ? (getPath(vars, 'task.id') as string) : '');
        const projectId = (typeof getPath(vars, 'task.projectId') === 'string' ? (getPath(vars, 'task.projectId') as string) : '') || (typeof vars['projectId'] === 'string' ? vars['projectId'] : '');
        const context: JsonObject = {
          ...(action.context ? (renderDeep(action.context, vars) as JsonObject) : {}),
          trigger: (vars['payload'] ?? {}) as Json,
          automationId: automation.id,
          automationRunId: run.id,
        };
        const wfRun = await workflows.startRun({
          workflowId,
          orgId: automation.orgId,
          projectId: isUuid(projectId) ? projectId : null,
          taskId: isUuid(taskId) ? taskId : null,
          context,
          startedBy: owner,
          // the workflow inherits why this run exists (a webhook-triggered workflow has no owner authority)
          provenance: actionProvenance(automation.id, run),
          // one workflow run per automation run & action, even if the action is retried
          idempotencyKey: `automation:${run.id}:${action.id ?? 'action'}:${workflowId}`,
        });
        return { workflowRunId: wfRun.id, workflowId, status: wfRun.status };
      }

      case 'create_task': {
        const projectId = renderTemplate(action.projectId || '', vars).trim() || (typeof vars['projectId'] === 'string' ? vars['projectId'] : '');
        if (!isUuid(projectId)) throw new Error('No project for the task; choose a project in the automation or map the integration to a project');
        const project = await this.#ctx.identity.getProject(projectId);
        if (!project || project.orgId !== automation.orgId) throw new Error('The project does not exist in this organization');
        const title = truncate(renderTemplate(action.title, vars).trim(), 500) || automation.name;
        const description = action.description ? renderTemplate(action.description, vars) : '';
        const assignee = action.assignee ? await this.#resolveAssignee(automation.orgId, action.assignee, vars) : null;
        const external = (vars['payload'] as JsonObject | undefined)?.['external'] as { kind?: string; id?: string; url?: string } | undefined;
        const sourceKind = (['sentry', 'github', 'linear'].includes(external?.kind ?? '') ? external!.kind : 'hive') as TaskSourceKind;
        const taskKey = action.dedupeKey ? renderTemplate(action.dedupeKey, vars).trim().slice(0, 500) : '';
        // PLQ-457 (D36): a task from a webhook gets the repository the webhook named (same project only)
        const repoId = await this.#repoOf(automation.orgId, projectId, vars);
        const input: CreateTaskInput = {
          orgId: automation.orgId,
          projectId,
          ...(repoId ? { repoId } : {}),
          title,
          description,
          ...(action.priority ? { priority: action.priority } : {}),
          ...(assignee ? { assignee } : {}),
          ...(action.labels?.length ? { labels: action.labels.map((l) => renderTemplate(l, vars)).filter(Boolean) } : {}),
          source: { kind: sourceKind, ...(external?.id ? { externalId: String(external.id) } : {}), ...(external?.url ? { url: external.url } : {}) },
          context: { automation: { id: automation.id, name: automation.name, runId: run.id }, trigger: (vars['payload'] ?? {}) as Json },
          ...(external?.url ? { links: [{ kind: 'url', url: external.url, title: external.kind === 'sentry' ? 'Sentry' : external.kind === 'github' ? 'GitHub' : 'Source' }] } : {}),
          ...(action.startWorkflowId ? { startWorkflowId: action.startWorkflowId, startWorkflowProvenance: actionProvenance(automation.id, run) } : {}),
        };
        let task: Task;
        let reused = false;
        if (taskKey) {
          ({ task, reused } = await services.tasks.createTaskDeduped({ ...input, dedupeKey: taskKey }, owner));
        } else {
          task = await services.tasks.createTask(input, owner);
        }
        const summary: JsonObject = { id: task.id, number: task.number, title: task.title, projectId: task.projectId, reused };
        if (reused) {
          // the event belongs to work already in progress: note it on the task, start nothing new
          await services.tasks
            .addComment(task.id, recurrenceComment(automation, vars), { kind: 'system' }, { automationId: automation.id, automationRunId: run.id })
            .catch((err: unknown) => this.#ctx.log.warn({ err, taskId: task.id }, 'recurrence comment failed'));
          throw new StepNoChanges({ task: summary, reused: true, reason: 'open_task_reused', dedupeKey: taskKey });
        }
        return { task: summary };
      }

      case 'post_message': {
        const body = renderTemplate(action.body, vars).trim();
        if (!body) throw new StepNoChanges({ reason: 'empty_message' });
        const channelId = renderTemplate(action.channelId, vars).trim();
        if (!isUuid(channelId)) throw new Error('No channel chosen for the message');
        const message = await services.chat.postMessage({
          channelId,
          author: { kind: 'system' },
          body,
          // rendered from a template (maybe from webhook data): re-checked against the owner every time
          orgId: automation.orgId,
          onBehalfOf: automation.ownerId,
          metadata: { automationId: automation.id, automationRunId: run.id, automationName: automation.name },
        });
        return { messageId: message.id, channelId };
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------------------------

  /**
   * PLQ-457 (D36): the payload's `repoId` (set from core data for webhooks, see
   * `Integrations.withProject`) when it is a repository of this org and of `projectId`; else null.
   */
  async #repoOf(orgId: Id, projectId: string | undefined, vars: JsonObject): Promise<Id | null> {
    const repoId = vars['repoId'];
    if (!isUuid(repoId) || !isUuid(projectId)) return null;
    const repo = await this.#ctx.identity.getProjectRepo(repoId).catch(() => null);
    return repo && repo.orgId === orgId && repo.projectId === projectId ? repo.id : null;
  }

  #vars(automation: AutomationDef, opts: StartOptions): JsonObject {
    const tz = automation.trigger.kind === 'schedule' ? automation.trigger.timezone || 'Europe/Warsaw' : 'Europe/Warsaw';
    const payload = opts.payload;
    const projectId = (typeof payload['projectId'] === 'string' && payload['projectId']) || automation.projectId || '';
    return {
      ...payload,
      payload,
      projectId,
      trigger: { kind: opts.triggerKind, event: opts.triggerEvent, source: opts.source ?? null, payload },
      automation: { id: automation.id, name: automation.name },
      now: new Date().toISOString(),
      date: localDate(tz),
    };
  }

  async #resolveAssignee(orgId: Id, assignee: { kind: 'user' | 'agent'; slugOrId: string }, vars: JsonObject): Promise<Actor | null> {
    const ref = renderTemplate(assignee.slugOrId, vars).trim();
    if (!ref) return null;
    if (assignee.kind === 'user') return isUuid(ref) && (await this.#ctx.identity.getOrgRole(ref, orgId)) ? { kind: 'user', id: ref } : null;
    const agents = this.#ctx.services.optional('agents');
    if (!agents) return null;
    const agent = isUuid(ref) ? await agents.getAgent(ref).catch(() => null) : await agents.getAgentBySlug(orgId, ref).catch(() => null);
    return agent && agent.orgId === orgId ? { kind: 'agent', id: agent.id } : null;
  }

  /**
   * An event reaches an automation only when its owner could see it: the payload ends up in
   * templates, agent prompts and the run history.
   */
  async #ownerMayRead(automation: AutomationDef, type: string, payload: JsonObject): Promise<boolean> {
    const owner = automation.ownerId;
    try {
      if (!(await this.#ctx.identity.getOrgRole(owner, automation.orgId))) return false;
      switch (type) {
        case 'chat.message.created': {
          const channelId = getPath(payload, 'message.channelId');
          if (!isUuid(channelId)) return false;
          const chat = this.#ctx.services.optional('chat');
          return chat ? await chat.canRead(owner, channelId) : false;
        }
        case 'knowledge.doc.changed': {
          const scope = getPath(payload, 'doc.scope') as { kind?: string; userId?: string; orgId?: string } | undefined;
          if (!scope || scope.orgId !== automation.orgId) return false;
          return scope.kind !== 'user' || scope.userId === owner;
        }
        case 'agent.run.finished': {
          const runId = getPath(payload, 'runId');
          if (!isUuid(runId)) return false;
          const agents = this.#ctx.services.optional('agents');
          return agents ? await agents.canReadRun(owner, runId) : false;
        }
        case 'workflow.approval.requested':
        case 'workflow.run.updated':
        case 'task.created':
        case 'task.updated':
        case 'project.created':
        case 'org.member.added':
          return true; // org-wide visibility; the org itself was matched above
        default:
          return false;
      }
    } catch (err) {
      this.#ctx.log.warn({ err, automationId: automation.id, type }, 'audience check failed; event not delivered');
      return false;
    }
  }

  #projectMatches(automation: AutomationDef, payload: JsonObject): boolean {
    if (!automation.projectId) return true;
    const p = payload['projectId'];
    return typeof p !== 'string' || !p || p === automation.projectId;
  }

  #inChain(automationId: Id): boolean {
    const chain = this.#chain.getStore();
    return !!chain && (chain.automationIds.includes(automationId) || chain.automationIds.length >= MAX_CHAIN_DEPTH);
  }

  #filterMentions(filter: JsonObject | undefined, prefix: string): boolean {
    return !!filter && JSON.stringify(filter).includes(prefix);
  }

  async #patterns(): Promise<string[]> {
    if (!this.#eventPatterns) this.#eventPatterns = await this.#repo.enabledEventTypes();
    return this.#eventPatterns;
  }

  #projectOf(payload: JsonObject): string | null {
    for (const path of ['projectId', 'task.projectId', 'run.projectId', 'channel.projectId', 'project.id']) {
      const v = getPath(payload, path);
      if (isUuid(v)) return v;
    }
    return null;
  }

  /** Find the org of a bus event payload. */
  async #resolveOrg(payload: unknown): Promise<Id | null> {
    if (!payload || typeof payload !== 'object') return null;
    const direct = getPath(payload, 'orgId');
    if (isUuid(direct)) return direct;
    for (const key of Object.keys(payload)) {
      const nested = getPath(payload, `${key}.orgId`);
      if (isUuid(nested)) return nested;
    }
    const scoped = getPath(payload, 'doc.scope.orgId');
    if (isUuid(scoped)) return scoped;
    const channelId = getPath(payload, 'message.channelId') ?? getPath(payload, 'channelId');
    if (isUuid(channelId)) return this.#orgOfChannel(channelId);
    const projectId = getPath(payload, 'projectId');
    if (isUuid(projectId)) return (await this.#ctx.identity.getProject(projectId))?.orgId ?? null;
    return null;
  }

  readonly #channelOrgCache = new Map<Id, Id | null>();

  async #orgOfChannel(channelId: Id): Promise<Id | null> {
    if (this.#channelOrgCache.has(channelId)) return this.#channelOrgCache.get(channelId) ?? null;
    let orgId: Id | null = null;
    const chat = this.#ctx.services.optional('chat');
    if (chat) {
      orgId = (await chat.getChannel(channelId).catch(() => null))?.orgId ?? null;
    }
    if (!orgId) {
      // Fallback for the chat module's table (if present); tolerate a different schema.
      try {
        const [row] = await this.#ctx.db<{ orgId: Id }[]>`SELECT org_id FROM chat_channels WHERE id = ${channelId}`;
        orgId = row?.orgId ?? null;
      } catch {
        orgId = null;
      }
    }
    if (this.#channelOrgCache.size > 5000) this.#channelOrgCache.clear();
    this.#channelOrgCache.set(channelId, orgId);
    return orgId;
  }

  /** Resolves when every run started so far has finished (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.#inflight.size > 0) await Promise.allSettled([...this.#inflight]);
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#abort.abort(new Error('The server is shutting down'));
    await Promise.race([this.idle(), new Promise((r) => setTimeout(r, 5000).unref())]);
  }
}
