import type { AutomationsService, Id, JsonObject, OrgRole } from '@hive/contracts';
import { roleAtLeast } from '@hive/contracts';
import { badRequest, forbidden, notFound, projectArchived, type ModuleContext, sm } from '../../sdk.ts';
import { fetchCiChecks } from './ci-checks.ts';
import type { AutomationEngine } from './engine.ts';
import type { Integrations } from './integrations.ts';
import type { PollManager } from './polling.ts';
import type { AutomationsRepo } from './repo.ts';
import { scheduleFromPreset, nextRuns, type Scheduler } from './schedule.ts';
import type { AutomationPatch } from './schemas.ts';
import type { AutomationActionDef, AutomationDef, AutomationInput, AutomationTriggerDef } from './types.ts';

/** Integration sources that may be referenced even before the plugin is present. */
const KNOWN_SOURCES = new Set(['github', 'sentry', 'linear']);

export interface AutomationsCore extends AutomationsService {
  update(id: Id, patch: AutomationPatch, actingUserId: Id): Promise<AutomationDef>;
  /** actingUserId null = system (catalog uninstall), no permission check */
  remove(id: Id, actingUserId: Id | null): Promise<void>;
  /** throws 403 unless the user may modify the automation (current owner or org admin) */
  assertCanEdit(automation: AutomationDef, userId: Id): Promise<void>;
  withNextRun(automation: AutomationDef): AutomationDef;
}

export function createAutomationsService(deps: {
  ctx: ModuleContext;
  repo: AutomationsRepo;
  engine: AutomationEngine;
  scheduler: Scheduler;
  integrations: Integrations;
  polls?: PollManager;
}): AutomationsCore {
  const { ctx, repo, engine, scheduler, integrations, polls } = deps;

  function normalizeTrigger(trigger: AutomationTriggerDef): AutomationTriggerDef {
    if (trigger.kind !== 'schedule') return trigger;
    const catchUp = trigger.catchUp ? { catchUp: trigger.catchUp } : {};
    if (trigger.preset && trigger.preset.type !== 'cron') {
      return { ...scheduleFromPreset(trigger.preset, trigger.timezone ? { timezone: trigger.timezone } : {}), ...catchUp };
    }
    return { kind: 'schedule', cron: trigger.cron.trim(), timezone: trigger.timezone || 'Europe/Warsaw', preset: { type: 'cron' }, ...catchUp };
  }

  async function validateRefs(
    orgId: Id,
    input: { projectId?: Id | null | undefined; trigger?: AutomationTriggerDef | undefined; actions?: AutomationActionDef[] | undefined; ownerId?: Id | undefined },
    effectiveOwnerId: Id,
  ): Promise<void> {
    if (input.projectId) {
      const project = await ctx.identity.getProject(input.projectId);
      if (!project || project.orgId !== orgId) throw badRequest(sm('projectDoesNotBelongOrganization'));
      // PLQ-631 (D89): nothing new is put into an archived project
      if (project.archivedAt) throw projectArchived();
    }
    if (input.ownerId && !(await ctx.identity.getOrgRole(input.ownerId, orgId))) throw badRequest(sm('ownerMustMemberOrganization'));
    const trigger = input.trigger;
    if (trigger?.kind === 'webhook' || trigger?.kind === 'poll') {
      const available = integrations.availableApps().some((a) => a.slug === trigger.source);
      if (!available && !KNOWN_SOURCES.has(trigger.source))
        throw badRequest(trigger.kind === 'poll' ? sm('unknownPollingSource', { source: trigger.source }) : sm('unknownWebhookSource', { source: trigger.source }));
    }
    for (const action of input.actions ?? []) {
      if (action.kind === 'create_task' && /^[0-9a-f-]{36}$/i.test(action.projectId)) {
        const project = await ctx.identity.getProject(action.projectId);
        if (!project || project.orgId !== orgId) throw badRequest(sm('taskProjectDoesNotBelongOrganization'));
        if (project.archivedAt) throw projectArchived();
      }
      const channelRef = action.kind === 'post_message' ? action.channelId : action.kind === 'run_agent' ? (action.postToChannelId ?? '') : '';
      if (/^[0-9a-f-]{36}$/i.test(channelRef)) {
        // the owner must be able to post there (templated ids are re-checked when the action runs)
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

  /**
   * PLQ-574 (D60, b2, c1): "Where to run" names a device of the automation's owner (or none = any
   * of the owner's online devices). Stored without 'my-device' (null is the default).
   */
  async function checkRunWhere(orgId: Id, ownerId: Id, runWhere: string | null | undefined): Promise<string | null | undefined> {
    if (runWhere === undefined) return undefined;
    if (runWhere === null || runWhere === 'my-device') return null;
    const deviceId = runWhere.slice('device:'.length);
    const runners = ctx.services.optional('runners');
    const own = runners?.runRunnerDevices ? await runners.runRunnerDevices(ownerId, orgId) : [];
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
      const runWhere = await checkRunWhere(orgId, ownerId, input.runWhere);
      const automation = await repo.insert({
        orgId,
        projectId: input.projectId ?? null,
        name: input.name.trim(),
        description: input.description ?? '',
        enabled: input.enabled ?? true,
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
      // a new owner does not move the device (D60): only a "Where to run" sent now is checked
      const runWhere = await checkRunWhere(current.orgId, patch.ownerId ?? current.ownerId, patch.runWhere);
      const updated = await repo.update(id, {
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
      if (!updated) throw notFound(sm('automationNotFound'));
      await sync(updated);
      await ctx.audit({ orgId: updated.orgId, actor: { kind: 'user', id: actingUserId }, action: 'automations.updated', target: id, data: { fields: Object.keys(patch) } });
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
      // not the creator: after an admin hands the automation to someone else, it runs on *their*
      // account (agents, memories); only the current owner or an admin may change or run it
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
      const payload: JsonObject = { ...(input.payload ?? {}), manual: true, startedBy: input.actingUserId };
      const runId = await engine.start(automation, { triggerKind: 'manual', triggerEvent: null, payload, skipDedupe: true, actingUserId: input.actingUserId });
      if (!runId) throw badRequest(sm('couldNotRunAutomation'));
      return { runId };
    },

    async githubAccess(orgId, projectId) {
      const raw = await integrations.rawSettings(orgId, 'github').catch(() => null);
      if (!raw || !raw.enabled) return { repo: null, token: null };
      const settings = raw.settings;
      const repos = Array.isArray(settings['repos']) ? (settings['repos'] as { projectId?: unknown; repo?: unknown }[]) : [];
      const mapped = repos.find((r) => r.projectId === projectId && typeof r.repo === 'string');
      // PLQ-451: the project's primary repository (mirrored into settings.githubRepo for older readers)
      const primary = mapped ? null : (await ctx.identity.listProjectRepos(projectId)).find((r) => r.primary && r.githubRepo);
      const project = mapped || primary ? null : await ctx.identity.getProject(projectId);
      const repo = (mapped?.repo as string | undefined) ?? primary?.githubRepo ?? (typeof project?.settings.githubRepo === 'string' ? project.settings.githubRepo : null);
      const token = typeof settings['token'] === 'string' && settings['token'] ? settings['token'] : null;
      return { repo: repo || null, token };
    },

    async ciChecks(orgId, query) {
      const raw = await integrations.rawSettings(orgId, 'github').catch(() => null);
      if (!raw || !raw.enabled) return { configured: false, repo: query.repo ?? null, ref: query.ref ?? null, checks: [] };
      let repo = query.repo ?? null;
      // PLQ-457 (D36): a project repository names the GitHub repository (never a repository of
      // another org or, with a project, of another project)
      if (!repo && query.repoId) {
        const r = await ctx.identity.getProjectRepo(query.repoId);
        if (r && r.orgId === orgId && (!query.projectId || r.projectId === query.projectId)) repo = r.githubRepo;
        if (!repo) return { configured: true, repo: null, ref: query.ref ?? null, checks: [], error: 'The project repository has no name on GitHub' };
      }
      if (!repo && query.projectId) repo = (await service.githubAccess(orgId, query.projectId)).repo;
      if (!repo && typeof raw.settings['defaultRepo'] === 'string' && raw.settings['defaultRepo']) repo = raw.settings['defaultRepo'];
      return fetchCiChecks(raw.settings, { ...query, repo });
    },

    appTools: (orgId, slugs) => integrations.tools(orgId, slugs),
    runAppAction: (orgId, action, input) => integrations.runAction(orgId, action, input),
    listAppActions: (orgId) => integrations.listActions(orgId),
    checkAppAction: (orgId, action, input, key) => integrations.checkAction(orgId, action, input, key),

    withNextRun(automation) {
      if (automation.trigger.kind !== 'schedule' || !automation.enabled) return { ...automation, nextRunAt: null };
      const next = scheduler.nextRun(automation.id) ?? nextRuns(automation.trigger, 1)[0] ?? null;
      return { ...automation, nextRunAt: next ? next.toISOString() : null };
    },
  };
  return service;
}
