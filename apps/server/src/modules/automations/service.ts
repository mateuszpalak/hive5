import type { AppsService, AutomationsService, Id, JsonObject, OrgRole } from '@hive/contracts';
import { roleAtLeast, isUuid } from '@hive/contracts';
import { badRequest, forbidden, notFound, projectArchived, type ModuleContext, sm } from '../../sdk.ts';
import { missingAfterEdit } from './catalog-file.ts';
import type { AutomationEngine } from './engine.ts';
import { isAvailableApp } from './integrations.ts';
import type { PollManager } from './polling.ts';
import type { AutomationsRepo } from './repo.ts';
import { askOwnerToTurnOn, assertCanRunByHand, assertOwnersWorkflows, changesDefinition, writesAllowedFor } from './owner-consent.ts';
import { scheduleFromPreset, nextRuns, type Scheduler } from './schedule.ts';
import type { AutomationPatch } from './schemas.ts';
import type { AutomationActionDef, AutomationDef, AutomationInput, AutomationTriggerDef } from './types.ts';

const KNOWN_SOURCES = new Set(['github', 'sentry', 'linear']);

export interface AutomationsCore extends AutomationsService {
  update(id: Id, patch: AutomationPatch, actingUserId: Id): Promise<AutomationDef>;
  remove(id: Id, actingUserId: Id | null): Promise<void>;
  assertCanEdit(automation: AutomationDef, userId: Id): Promise<void>;
  withNextRun(automation: AutomationDef): AutomationDef;
}

export function normalizeTrigger(trigger: AutomationTriggerDef): AutomationTriggerDef {
  if (trigger.kind !== 'schedule') return trigger;
  const catchUp = trigger.catchUp ? { catchUp: trigger.catchUp } : {};
  if (trigger.preset && trigger.preset.type !== 'cron') {
    return { ...scheduleFromPreset(trigger.preset, trigger.timezone ? { timezone: trigger.timezone } : {}), ...catchUp };
  }
  return { kind: 'schedule', cron: trigger.cron.trim(), timezone: trigger.timezone || 'Europe/Warsaw', preset: { type: 'cron' }, ...catchUp };
}

export function createAutomationsService(deps: {
  ctx: ModuleContext;
  repo: AutomationsRepo;
  engine: AutomationEngine;
  scheduler: Scheduler;
  apps: () => AppsService;
  polls?: PollManager;
}): AutomationsCore {
  const { ctx, repo, engine, scheduler, apps, polls } = deps;

  async function validateRefs(
    orgId: Id,
    input: { projectId?: Id | null | undefined; trigger?: AutomationTriggerDef | undefined; actions?: AutomationActionDef[] | undefined; ownerId?: Id | undefined },
    effectiveOwnerId: Id,
  ): Promise<void> {
    if (input.projectId) {
      const project = await ctx.identity.getProject(input.projectId);
      if (!project || project.orgId !== orgId) throw badRequest(sm('projectDoesNotBelongOrganization'));
      if (project.archivedAt) throw projectArchived();
    }
    if (input.ownerId && !(await ctx.identity.getOrgRole(input.ownerId, orgId))) throw badRequest(sm('ownerMustMemberOrganization'));
    const trigger = input.trigger;
    if (trigger?.kind === 'webhook' || trigger?.kind === 'poll') {
      if (!isAvailableApp(apps(), trigger.source) && !KNOWN_SOURCES.has(trigger.source))
        throw badRequest(trigger.kind === 'poll' ? sm('unknownPollingSource', { source: trigger.source }) : sm('unknownWebhookSource', { source: trigger.source }));
    }
    for (const action of input.actions ?? []) {
      if (action.kind === 'create_task' && isUuid(action.projectId)) {
        const project = await ctx.identity.getProject(action.projectId);
        if (!project || project.orgId !== orgId) throw badRequest(sm('taskProjectDoesNotBelongOrganization'));
        if (project.archivedAt) throw projectArchived();
      }
      const channelRef = action.kind === 'post_message' ? action.channelId : action.kind === 'run_agent' ? (action.postToChannelId ?? '') : '';
      if (isUuid(channelRef)) {
        const chat = ctx.services.optional('chat');
        const channel = chat ? await chat.getChannel(channelRef).catch(() => null) : null;
        if (!chat || !channel || channel.orgId !== orgId || !(await chat.canWrite(effectiveOwnerId, channelRef))) {
          throw badRequest(sm('automationOwnerCannotWriteChosenChannel'));
        }
      }
      if (action.kind === 'run_agent' && action.agentId) {
        const agents = ctx.services.optional('agents');
        const agent = agents ? await agents.getAgent(action.agentId).catch(() => null) : undefined;
        if (agent === null || (agent && agent.orgId !== orgId)) throw badRequest(sm('chosenAgentDoesNotExistOrganization'));
      }
    }
    if (!input.projectId && input.trigger?.kind === 'schedule' && input.actions?.some((a) => a.kind === 'create_task' && !a.projectId)) {
      throw badRequest(sm('scheduledTaskNeedsProjectChooseProject'));
    }
  }

  async function checkRunWhere(orgId: Id, ownerId: Id, runWhere: string | null | undefined): Promise<string | null | undefined> {
    if (runWhere === undefined) return undefined;
    if (runWhere === null || runWhere === 'my-device') return null;
    const deviceId = runWhere.slice('device:'.length);
    const runners = ctx.services.optional('runners');
    const own = runners ? await runners.runRunnerDevices(ownerId, orgId) : [];
    if (!own.some((d) => d.id === deviceId)) throw badRequest(sm('runWhereDeviceNotAuthor'));
    return runWhere;
  }

  async function sync(automation: AutomationDef): Promise<void> {
    scheduler.sync(automation.id, automation.trigger.kind === 'schedule' ? automation.trigger : null, automation.enabled);
    engine.invalidateEventCache();
    await polls?.syncAutomation(automation);
  }

  async function role(userId: Id, orgId: Id): Promise<OrgRole | null> {
    return ctx.identity.getOrgRole(userId, orgId);
  }

  const service: AutomationsCore = {
    emitTrigger: (input) => engine.emitTrigger(input),

    async createAutomation(orgId: Id, input: AutomationInput, actingUserId: Id): Promise<AutomationDef> {
      const actingRole = await role(actingUserId, orgId);
      if (!actingRole) throw forbidden(sm('notMemberOrganization'));
      const ownerId = input.ownerId ?? actingUserId;
      if (ownerId !== actingUserId && !roleAtLeast(actingRole, 'admin')) throw forbidden(sm('onlyAdminSetAnotherOwner'));
      const trigger = normalizeTrigger(input.trigger);
      await validateRefs(orgId, { projectId: input.projectId, trigger, actions: input.actions, ownerId }, ownerId);
      await assertOwnersWorkflows(ctx, { orgId, ownerId }, input.actions);
      const runWhere = await checkRunWhere(orgId, ownerId, input.runWhere);
      const automation = await repo.insert({
        orgId,
        projectId: input.projectId ?? null,
        name: input.name.trim(),
        description: input.description ?? '',
        enabled: (input.enabled ?? true) && ownerId === actingUserId,
        trigger,
        actions: input.actions,
        dedupeKey: input.dedupeKey ?? '',
        ownerId,
        createdBy: actingUserId,
        catalogSlug: input.catalogSlug ?? null,
        runWhere: runWhere ?? null,
      });
      await sync(automation);
      await ctx.audit({ orgId, actor: { kind: 'user', id: actingUserId }, action: 'automations.created', target: automation.id, data: { name: automation.name } });
      if (ownerId !== actingUserId) await askOwnerToTurnOn(ctx, automation, actingUserId);
      await ctx.bus.emit('automation.updated', { automation }, { audience: { org: orgId } });
      return service.withNextRun(automation);
    },

    async update(id, patch, actingUserId) {
      const current = await repo.get(id);
      if (!current) throw notFound(sm('automationNotFound'));
      await service.assertCanEdit(current, actingUserId);
      if (patch.ownerId && patch.ownerId !== current.ownerId && patch.ownerId !== actingUserId) {
        const r = await role(actingUserId, current.orgId);
        if (!r || !roleAtLeast(r, 'admin')) throw forbidden(sm('onlyAdminSetAnotherOwner'));
      }
      const trigger = patch.trigger ? normalizeTrigger(patch.trigger) : undefined;
      const merged = {
        projectId: patch.projectId !== undefined ? patch.projectId : current.projectId,
        trigger: trigger ?? current.trigger,
        actions: patch.actions ?? current.actions,
      };
      await validateRefs(current.orgId, { ...merged, ownerId: patch.ownerId }, patch.ownerId ?? current.ownerId);
      const runWhere = await checkRunWhere(current.orgId, patch.ownerId ?? current.ownerId, patch.runWhere);
      const writes = writesAllowedFor(actingUserId, current, {
        ...(runWhere !== undefined ? { runWhere } : {}),
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.dedupeKey !== undefined ? { dedupeKey: patch.dedupeKey } : {}),
        ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId } : {}),
        ...(patch.actions !== undefined ? { actions: patch.actions } : {}),
        ...(trigger ? { trigger } : {}),
      });
      if (writes.enabled || writes.actions || writes.ownerId) await assertOwnersWorkflows(ctx, { orgId: current.orgId, ownerId: writes.ownerId ?? current.ownerId }, merged.actions);
      const updated = await repo.update(id, { ...writes, ...(await missingAfterEdit(ctx, current, { ...merged, projectId: merged.projectId ?? null })) });
      if (!updated) throw notFound(sm('automationNotFound'));
      await sync(updated);
      await ctx.audit({ orgId: updated.orgId, actor: { kind: 'user', id: actingUserId }, action: 'automations.updated', target: id, data: { fields: Object.keys(patch) } });
      if (updated.ownerId !== actingUserId && patch.enabled !== false && changesDefinition(current, writes)) await askOwnerToTurnOn(ctx, updated, actingUserId);
      await ctx.bus.emit('automation.updated', { automation: updated }, { audience: { org: updated.orgId } });
      return service.withNextRun(updated);
    },

    async remove(id, actingUserId) {
      const current = await repo.get(id);
      if (!current) throw notFound(sm('automationNotFound'));
      if (actingUserId) await service.assertCanEdit(current, actingUserId);
      await repo.delete(id);
      scheduler.remove(id);
      engine.invalidateEventCache();
      await ctx.audit({ orgId: current.orgId, actor: actingUserId ? { kind: 'user', id: actingUserId } : { kind: 'system' }, action: 'automations.deleted', target: id, data: { name: current.name } });
      await ctx.bus.emit('automation.deleted', { automationId: id, orgId: current.orgId }, { audience: { org: current.orgId } });
    },

    async assertCanEdit(automation, userId) {
      const r = await role(userId, automation.orgId);
      if (!r) throw forbidden(sm('notMemberOrganization'));
      if (automation.ownerId === userId || roleAtLeast(r, 'admin')) return;
      throw forbidden(sm('onlyAutomationOwnerAdminChange'));
    },

    async getAutomation(id) {
      const a = await repo.get(id);
      return a ? service.withNextRun(a) : null;
    },

    async listAutomations(orgId) {
      return (await repo.list(orgId)).map((a) => service.withNextRun(a));
    },

    async runNow(id, input) {
      const automation = await repo.get(id);
      if (!automation) throw notFound(sm('automationNotFound'));
      await service.assertCanEdit(automation, input.actingUserId);
      assertCanRunByHand(automation, input.actingUserId);
      const payload: JsonObject = { ...(input.payload ?? {}), manual: true, startedBy: input.actingUserId };
      const runId = await engine.start(automation, { triggerKind: 'manual', triggerEvent: null, payload, skipDedupe: true, actingUserId: input.actingUserId });
      if (!runId) throw badRequest(sm('couldNotRunAutomation'));
      return { runId };
    },

    withNextRun(automation) {
      if (automation.trigger.kind !== 'schedule' || !automation.enabled) return { ...automation, nextRunAt: null };
      const next = scheduler.nextRun(automation.id) ?? nextRuns(automation.trigger, 1)[0] ?? null;
      return { ...automation, nextRunAt: next ? next.toISOString() : null };
    },
  };
  return service;
}
