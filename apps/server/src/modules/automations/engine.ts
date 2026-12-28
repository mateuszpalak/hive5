import { isModuleOn, notifyUsers, sm } from '../../sdk.ts';
import { automationRunProvenance } from './provenance.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { EmitTriggerInput, HiveEventType, Id, Json, JsonObject, RunnerHold, RunProvenance } from '@hive/contracts';
import { describeRunnerHold, expiredRunnerHold, isUnattendedProvenance, unattendedRunnerOf, errorMessage, isUuid } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { INTERNAL_EVENTS } from './catalog.ts';
import { matchesEventName, matchesFilter } from './filter.ts';
import { catchUpPolicy, missedTicks, ticksToRun } from './catchup.ts';
import type { SeenEvents } from './polling.ts';
import type { AutomationsRepo, RunsRepo } from './repo.ts';
import { filterMatcher } from './safe-regex.ts';
import { slotOf } from './schedule.ts';
import type { PrFixLoop } from './pr-fix/loop.ts';
import { canChangeThePullRequest, GUARD_MESSAGES, guardAgainstLoop, type GuardReason } from './loop-guard.ts';
import { getPath, renderTemplate } from './template.ts';
import { createActionRunner, type ActionRunner } from './engine/actions.ts';
import { StepNoChanges, truncate } from './engine/shared.ts';
import type { AutomationActionDef, AutomationDef, AutomationRunRecord, AutomationRunStatus, RunStep, RunTriggerKind } from './types.ts';

export function needsUnattendedRunner(automation: Pick<AutomationDef, 'actions'>, provenance: RunProvenance | null): boolean {
  return automation.actions.some((a) => a.kind === 'run_agent') && isUnattendedProvenance(provenance);
}

const IGNORED_EVENTS = new Set<string>(['presence.changed', 'notification', 'chat.message.streaming', 'chat.unread.changed', 'chat.reaction.changed', 'agent.run.event', 'user.settings.changed']);

export const TRIGGERABLE_EVENTS: ReadonlySet<string> = new Set(INTERNAL_EVENTS.map((e) => e.event));

const MAX_CHAIN_DEPTH = 3;

interface Chain {
  automationIds: Id[];
}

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
  skipDedupe?: boolean;
  actingUserId?: Id;
  dedupeKey?: string | null;
}

export { isNoChangesResult, NO_CHANGES_HINT, NO_CHANGES_MARKER } from './engine/shared.ts';

export class AutomationEngine {
  readonly #ctx: ModuleContext;
  readonly #repo: AutomationsRepo;
  readonly #runs: RunsRepo;
  readonly #chain = new AsyncLocalStorage<Chain>();
  readonly #inflight = new Set<Promise<unknown>>();
  readonly #runningScheduled = new Set<Id>();
  readonly #runPromises = new Map<Id, Promise<unknown>>();
  readonly #catchingUp = new Set<Id>();
  readonly #abort = new AbortController();
  #seen: SeenEvents | null = null;
  #eventPatterns: string[] | null = null;
  #closed = false;
  readonly #runAction: ActionRunner;
  readonly #prFixes: Pick<PrFixLoop, 'handles'> | null;

  constructor(ctx: ModuleContext, repo: AutomationsRepo, runs: RunsRepo, seen?: SeenEvents, prFixes?: Pick<PrFixLoop, 'handles'>) {
    this.#ctx = ctx;
    this.#repo = repo;
    this.#runs = runs;
    this.#seen = seen ?? null;
    this.#prFixes = prFixes ?? null;
    this.#runAction = createActionRunner(ctx, this.#abort.signal);
  }

  #moduleOn(orgId: Id): Promise<boolean> {
    return isModuleOn(this.#ctx, orgId, 'automations');
  }

  async emitTrigger(input: EmitTriggerInput, opts: { via?: 'webhook' | 'poll' } = {}): Promise<{ runIds: Id[] }> {
    if (this.#closed) return { runIds: [] };
    if (!(await this.#moduleOn(input.orgId))) return { runIds: [] };
    const source = input.kind === 'webhook' ? (input.source ?? '') : null;
    if (input.kind === 'webhook' && source && opts.via !== 'poll' && this.#seen) {
      await this.#seen.recordWebhook(input.orgId, source, input.event).catch((err) => this.#ctx.log.warn({ err }, 'webhook activity not recorded'));
      const key = input.idempotencyKey ?? (typeof input.payload['dedupeKey'] === 'string' ? input.payload['dedupeKey'] : '');
      if (key) {
        const first = await this.#seen.claim(input.orgId, source, key, 'webhook').catch(() => null);
        if (first === 'poll') {
          this.#ctx.log.info({ source, event: input.event, key }, 'webhook event already delivered by polling');
          return { runIds: [] };
        }
        if (first && input.payload['deliverOnce'] === true) {
          this.#ctx.log.info({ source, event: input.event, key }, 'event already handled');
          return { runIds: [] };
        }
      }
    }
    const candidates = await this.#repo.listCandidates(input.orgId, input.kind, source);
    let fixedByLoop: Promise<boolean> | null = null;
    const inFixLoop = () => (fixedByLoop ??= source === 'github' && this.#prFixes ? this.#prFixes.handles(input.orgId, input.event, input.payload) : Promise.resolve(false));
    const runIds: Id[] = [];
    for (const automation of candidates) {
      const trigger = automation.trigger;
      if (trigger.kind === 'schedule') continue;
      if (!matchesEventName(trigger.event, input.event)) continue;
      if (!this.#projectMatches(automation, input.payload)) continue;
      if (!(await matchesFilter(trigger.filter, input.payload, filterMatcher(input.orgId)))) continue;
      if (this.#inChain(automation.id)) continue;
      const opts: StartOptions = { triggerKind: input.kind, triggerEvent: input.event, source, payload: input.payload };
      const guarded = canChangeThePullRequest(automation.actions) && (await inFixLoop()) ? 'pr_fix' : await guardAgainstLoop(this.#ctx, automation, input.payload);
      if (guarded) {
        await this.#recordGuarded(automation, opts, guarded);
        continue;
      }
      const runId = await this.start(automation, opts);
      if (runId) runIds.push(runId);
    }
    return { runIds };
  }

  async onBusEvent(type: HiveEventType, payload: unknown): Promise<void> {
    if (this.#closed || IGNORED_EVENTS.has(type) || type.startsWith('automation.') || !TRIGGERABLE_EVENTS.has(type)) return;
    const patterns = await this.#patterns();
    if (!patterns.some((p) => matchesEventName(p, type))) return;
    const chain = this.#chain.getStore();
    if (chain && chain.automationIds.length >= MAX_CHAIN_DEPTH) return;
    const orgId = await this.#resolveOrg(payload);
    if (!orgId) {
      this.#ctx.log.debug({ type }, 'event without resolvable org; automations skipped');
      return;
    }
    if (!(await this.#moduleOn(orgId))) return;
    const json = (toJson(payload) ?? {}) as JsonObject;
    const projectId = this.#projectOf(json);
    const enriched: JsonObject = { ...json, ...(projectId && !json['projectId'] ? { projectId } : {}), orgId };
    const candidates = await this.#repo.listCandidates(orgId, 'event', null);
    for (const automation of candidates) {
      const trigger = automation.trigger;
      if (trigger.kind !== 'event' || trigger.event !== type) continue;
      if (type === 'chat.message.created' && !this.#filterMentions(trigger.filter, 'message.author') && getPath(json, 'message.author.kind') !== 'user') continue;
      if (!this.#projectMatches(automation, enriched)) continue;
      if (!(await this.#ownerMayRead(automation, type, json))) continue;
      if (!(await matchesFilter(trigger.filter, enriched, filterMatcher(orgId)))) continue;
      if (this.#inChain(automation.id)) continue;
      await this.start(automation, { triggerKind: 'event', triggerEvent: type, payload: enriched });
    }
  }

  async fireSchedule(automationId: Id, slot: Date): Promise<Id | null> {
    if (this.#closed) return null;
    if (this.#runningScheduled.has(automationId) || this.#catchingUp.has(automationId)) {
      await this.#repo.claimSlot(automationId, slot);
      this.#ctx.log.info({ automationId }, 'previous scheduled run still running; tick skipped');
      return null;
    }
    if (!(await this.#repo.claimSlot(automationId, slot))) return null;
    const automation = await this.#repo.get(automationId);
    if (!automation || !automation.enabled || automation.trigger.kind !== 'schedule') return null;
    if (!(await this.#moduleOn(automation.orgId))) return null;
    return this.start(automation, { triggerKind: 'schedule', triggerEvent: null, payload: { scheduledAt: slot.toISOString() } });
  }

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
    if (!(await this.#moduleOn(automation.orgId))) {
      await this.#repo.claimSlot(automationId, latest);
      return { missed: missed.total, runIds: [] };
    }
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
        if (!(await this.#repo.claimSlot(automationId, slot))) continue;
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
        await this.waitForRun(runId);
      }
      await this.#repo.claimSlot(automationId, latest);
      this.#ctx.log.info({ automationId, missed: missed.total, policy, runs: runIds.length }, 'missed schedule ticks caught up');
      return { missed: missed.total, runIds };
    } finally {
      this.#catchingUp.delete(automationId);
    }
  }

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

  async firePoll(automation: AutomationDef, event: string, source: string, payload: JsonObject, key: string | null): Promise<Id | null> {
    if (this.#closed || automation.trigger.kind !== 'poll') return null;
    if (!(await this.#moduleOn(automation.orgId))) return null;
    if (!this.#projectMatches(automation, payload)) return null;
    if (!(await matchesFilter(automation.trigger.filter, payload, filterMatcher(automation.orgId)))) return null;
    return this.start(automation, { triggerKind: 'poll', triggerEvent: event, source, payload, ...(key ? { dedupeKey: key } : {}) });
  }

  async waitForRun(runId: Id): Promise<void> {
    await this.#runPromises.get(runId)?.catch(() => {});
  }

  invalidateEventCache(): void {
    this.#eventPatterns = null;
  }

  async start(automation: AutomationDef, opts: StartOptions): Promise<Id | null> {
    const vars = this.#vars(automation, opts);
    let dedupeKey: string | null = null;
    if (!opts.skipDedupe) {
      const fromTemplate = automation.dedupeKey ? renderTemplate(automation.dedupeKey, vars).trim() : '';
      const fromPayload = typeof opts.payload['dedupeKey'] === 'string' ? opts.payload['dedupeKey'] : '';
      dedupeKey = (fromTemplate || opts.dedupeKey || fromPayload).slice(0, 500) || null;
    }
    const base = {
      automationId: automation.id,
      orgId: automation.orgId,
      ownerId: automation.ownerId,
      triggerKind: opts.triggerKind,
      triggerEvent: opts.triggerEvent,
      payload: opts.payload,
      provenance: automationRunProvenance(automation, opts),
    };
    const unattended = needsUnattendedRunner(automation, base.provenance);
    if (unattended && opts.triggerKind === 'schedule') {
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

  async #recordGuarded(automation: AutomationDef, opts: StartOptions, reason: GuardReason): Promise<void> {
    const run = await this.#runs.start({
      automationId: automation.id,
      orgId: automation.orgId,
      ownerId: automation.ownerId,
      triggerKind: opts.triggerKind,
      triggerEvent: opts.triggerEvent,
      payload: opts.payload,
      provenance: automationRunProvenance(automation, opts),
      dedupeKey: null,
    });
    await this.#afterRun(automation, await this.#runs.finish(run.id, { status: 'no_changes', steps: [], output: { reason, message: GUARD_MESSAGES[reason] }, error: null }));
  }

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

  async #placeUnattended(automation: AutomationDef): Promise<ReturnType<typeof unattendedRunnerOf>> {
    const runners = this.#ctx.services.optional('runners');
    const devices = runners ? await runners.runRunnerDevices(automation.ownerId, automation.orgId) : null;
    const preferredDeviceId = runners ? await runners.preferredDeviceOf(automation.ownerId, automation.orgId) : null;
    return unattendedRunnerOf({ payerUserId: automation.ownerId, runWhere: automation.runWhere, devices, preferredDeviceId });
  }

  async #holdRun(automation: AutomationDef, run: AutomationRunRecord, hold: RunnerHold): Promise<void> {
    const held = await this.#runs.hold(run.id, hold, describeRunnerHold(hold));
    this.#ctx.log.info({ automationId: automation.id, runId: run.id, hold }, "automatic start waits for the owner's device");
    await this.#afterRun(automation, held);
    if (hold.state === 'blocked') await this.#notifyNoRunner(automation, hold);
  }

  async #notifyNoRunner(automation: AutomationDef, hold: RunnerHold): Promise<void> {
    if (hold.state !== 'blocked') return;
    await notifyUsers(this.#ctx, [automation.ownerId], {
      kind: 'approval',
      title: sm('notify.automationNoRunner', { name: automation.name }),
      body: sm(`runnerHold.${hold.reason}`),
      link: `/automations/${automation.id}`,
    });
  }

  async resumeWaiting(device: { id: Id; ownerId: Id; orgId: Id }): Promise<number> {
    if (this.#closed) return 0;
    let started = 0;
    for (const waiting of await this.#runs.waiting({ orgId: device.orgId, ownerId: device.ownerId })) {
      const hold = waiting.runnerHold;
      if (!hold || hold.state !== 'waiting' || (!hold.anyDevice && hold.deviceId !== device.id)) continue;
      const automation = await this.#repo.get(waiting.automationId);
      if (!automation?.enabled) continue;
      const placed = await this.#placeUnattended(automation);
      if (placed.kind === 'hold') {
        if (placed.hold.state === 'blocked') await this.#holdRun(automation, waiting, placed.hold);
        continue;
      }
      const run = await this.#runs.unhold(waiting.id, automation.ownerId);
      if (!run) continue;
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
          const message = errorMessage(err) || String(err);
          steps.push({ index, kind: action.kind, status: 'failed', output: null, error: message, startedAt, finishedAt });
          status = 'failed';
          error = `Action ${index + 1} (${action.kind}): ${message}`;
        }
      }
    }

    const output: JsonObject = { steps: steps.length, results: outputs };
    let finished = await this.#runs.finish(run.id, { status, steps, output, error });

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
      await notifyUsers(this.#ctx, [automation.ownerId], {
        id: run.id,
        kind: 'system',
        title: sm('notify.automationFailed', { name: automation.name }),
        body: run.error === null ? sm('notify.unknownError') : truncate(run.error, 300),
        link: `/automations/${automation.id}`,
      });
    }
    void this.#runs.prune(automation.id).catch(() => {});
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
          return true;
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
    const chat = this.#ctx.services.optional('chat');
    const orgId = chat ? ((await chat.getChannel(channelId).catch(() => null))?.orgId ?? null) : null;
    if (this.#channelOrgCache.size > 5000) this.#channelOrgCache.clear();
    this.#channelOrgCache.set(channelId, orgId);
    return orgId;
  }

  async idle(): Promise<void> {
    while (this.#inflight.size > 0) await Promise.allSettled([...this.#inflight]);
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#abort.abort(new Error('The server is shutting down'));
    await Promise.race([this.idle(), new Promise((r) => setTimeout(r, 5000).unref())]);
  }
}
