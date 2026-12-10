import { readFile } from 'node:fs/promises';
import { agentManifestSchema } from '@hive/plugin-sdk';
import { agentNetworkRefusal, planFirstSupport, type AgentNetworkSetting, type AgentRunHandle, type Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, conflict, HttpError, notFound, resolveItemFile, sm } from '../../sdk.ts';
import { getRunLongFlow, listDecisions, recordDecision } from './decide-and-report.ts';
import { createRunAccess } from './access.ts';
import { eraseConversationRuns } from './conversation-erase.ts';
import type { Egress } from './egress.ts';
import type { ProvidersServiceImpl } from './providers.ts';
import * as repo from './repo.ts';
import { assertProviderModel } from './run-model.ts';
import type { RunManager } from './runner.ts';
import { createUsageService } from './usage.ts';
import { agentInputSchema, agentPatchSchema, type AgentCreateSource, type AgentDetails, type AgentInput, type AgentInputParsed, type AgentPatch, type AgentsServiceImpl } from './types.ts';

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function createAgentsService(
  ctx: ModuleContext,
  deps: { runs: RunManager; providers: ProvidersServiceImpl; egress?: Egress | null },
): AgentsServiceImpl & {
  archiveAgent(agentId: Id): Promise<void>;
  archiveMarketplaceAgents(orgId: Id, slug: string): Promise<number>;
} {
  const { runs, providers } = deps;
  const access = createRunAccess(ctx);

  /**
   * A fixed device runner must be usable by the person saving the agent (own device or shared with
   * them); otherwise every run would fail later. Sharing a device with a person covers the agents
   * they run: runs always execute as some person, never as the agent itself.
   */
  async function validateRunner(orgId: Id, runnerTarget: string | undefined, actingUserId: Id | null): Promise<void> {
    if (!runnerTarget || !runnerTarget.startsWith('device:') || !actingUserId) return;
    const runners = ctx.services.optional('runners');
    if (!runners) throw badRequest(sm('runningDevicesUnavailableServerSetRunner'));
    const resolved = await runners.resolveDevice(actingUserId, orgId, runnerTarget);
    if (!resolved) throw badRequest(sm('noAccessChosenDeviceRemovedChoose'));
  }

  async function validate(orgId: Id, input: Partial<AgentInputParsed>): Promise<void> {
    if (input.provider) assertProviderModel(await providers.info(), input.provider, input.model);
    // PLQ-540 (D52): a concrete reviewer names an installed provider and one of its models
    for (const spec of input.reviewModels ?? []) if (spec.kind === 'model') assertProviderModel(await providers.info(), spec.provider, spec.model);
    if (input.knowledgeScope?.kind === 'project') {
      const project = await ctx.identity.getProject(input.knowledgeScope.projectId);
      if (!project || project.orgId !== orgId) throw badRequest(sm('projectKnowledgeScopeDoesNotBelong'));
    }
  }

  /** PLQ-433: "Plan first" only for providers that can plan first (Codex, PLQ-427, cannot) */
  async function validatePlanFirst(provider: string, planFirst: boolean | undefined): Promise<void> {
    if (planFirst !== true) return;
    const support = planFirstSupport((await providers.info()).find((p) => p.id === provider));
    if (support.status === 'unsupported') throw new HttpError(400, 'plan_first_unsupported', support.reason);
  }

  /**
   * PLQ-562: narrowing is always allowed; widening ("allowlist + extra domains" with domains, "Full
   * access") only when the org permits it (Settings → Agent network). An unchanged setting is not
   * checked again, so an agent whose permission was withdrawn later can still be edited (its runs
   * apply the stricter result).
   */
  async function validateNetwork(orgId: Id, setting: AgentNetworkSetting | undefined, existing?: AgentNetworkSetting): Promise<void> {
    if (!setting || (existing && existing.mode === setting.mode && sameList(existing.extraDomains, setting.extraDomains))) return;
    if (setting.mode !== 'full' && setting.mode !== 'allowlist_plus') return;
    const refusal = agentNetworkRefusal(setting, (await deps.egress?.permissions(orgId)) ?? {});
    if (refusal === 'full_access_not_permitted') throw new HttpError(403, 'agent_network_not_permitted', sm('agentFullNetworkNotPermitted'));
    if (refusal) throw new HttpError(403, 'agent_network_not_permitted', sm('agentExtraDomainsNotPermitted'));
  }

  /** v3: owner / allowlist must be members of the org */
  async function validateMembers(orgId: Id, ids: Id[], what: string): Promise<void> {
    for (const id of new Set(ids)) {
      if (!(await ctx.auth.getOrgRole(id, orgId))) throw badRequest(sm('personOutsideOrganization', { what }));
    }
  }

  async function emitAgent(type: 'agent.created' | 'agent.updated', agent: AgentDetails): Promise<void> {
    await ctx.bus.emit(type, { agent }, { audience: { org: agent.orgId } });
  }

  const service: AgentsServiceImpl & { archiveAgent(agentId: Id): Promise<void>; archiveMarketplaceAgents(orgId: Id, slug: string): Promise<number> } = {
    async runAgent(agentId: Id, options: Parameters<AgentsServiceImpl['runAgent']>[1]): Promise<AgentRunHandle> {
      return runs.start(agentId, options);
    },
    getAgent: (agentId: Id) => repo.getAgent(ctx.db, agentId),
    getAgentDetails: (agentId: Id, viewerId?: Id) => repo.getAgent(ctx.db, agentId, viewerId),
    getAgentBySlug: (orgId: Id, slug: string) => repo.getAgentBySlug(ctx.db, orgId, slug),
    listAgents: (orgId: Id) => repo.listAgents(ctx.db, orgId),
    getRun: (runId: Id) => repo.getRun(ctx.db, runId),
    async canReadRun(userId: Id, runId: Id) {
      const run = await repo.getRun(ctx.db, runId);
      return run !== null && (await access.canRead(userId, run));
    },
    getHandle: (runId: Id) => runs.get(runId),
    // PLQ-561 (D57) "Decide and report"
    getRunLongFlow: (runId: Id) => getRunLongFlow(ctx.db, runId),
    recordDecision: (input) => recordDecision(ctx, input),
    listDecisions: (query) => listDecisions(ctx.db, query),
    /** PLAN §15.1 p.8: `ctx.services.agents.usage` */
    usage: createUsageService(ctx.db),
    async cancelRun(runId: Id, reason?: string) {
      await runs.cancel(runId, reason);
    },
    // PLQ-638 (D88): a deleted chat conversation tab takes the content of its runs with it
    eraseConversationRuns: (input) => eraseConversationRuns(ctx, input),
    async steerRun(runId: Id, text: string, author: { id: Id; name: string }) {
      await runs.steer(runId, text, author);
    },

    async createAgent(orgId: Id, rawInput: AgentInput, actingUserId: Id | null, source?: AgentCreateSource) {
      const input = agentInputSchema.parse(rawInput);
      // PLQ-629: a second agent from the same catalog template only on purpose (the dialog's "Create another copy")
      if (source?.source === 'custom' && source.sourceSlug && !source.copy) {
        const existing = await repo.findAgentFromTemplate(ctx.db, orgId, source.sourceSlug);
        if (existing) throw conflict(sm('agentFromTemplateExists', { name: existing.name, slug: existing.slug }), { agentId: existing.id, slug: existing.slug });
      }
      await validate(orgId, input);
      await validateRunner(orgId, input.runnerTarget, actingUserId);
      await validatePlanFirst(input.provider, input.planFirst);
      await validateNetwork(orgId, input.network);
      if (input.invocationPolicy?.allowlist.length) await validateMembers(orgId, input.invocationPolicy.allowlist, 'List of people who can call the agent');
      if (input.slug && (await repo.getAgentBySlug(ctx.db, orgId, input.slug))) input.slug = await repo.uniqueSlug(ctx.db, orgId, input.slug);
      const agent = await repo.insertAgent(ctx.db, orgId, input, {
        authorId: actingUserId,
        source: source?.source ?? 'custom',
        sourceSlug: source?.sourceSlug ?? null,
        ...(source?.version ? { version: source.version } : {}),
      });
      await emitAgent('agent.created', agent);
      await ctx.audit({
        orgId,
        actor: actingUserId ? { kind: 'user', id: actingUserId } : { kind: 'system' },
        action: 'agent.created',
        target: agent.id,
        data: { name: agent.name, ...(input.network && input.network.mode !== 'allowlist' ? { network: input.network } : {}) },
      });
      return agent;
    },

    async updateAgent(agentId: Id, rawPatch: AgentPatch, actingUserId: Id | null = null) {
      const patch = agentPatchSchema.parse(rawPatch);
      const existing = await repo.getAgent(ctx.db, agentId);
      if (!existing || existing.archivedAt) throw notFound(sm('agentNotFound'));
      await validate(existing.orgId, { ...patch, provider: patch.provider ?? existing.provider, model: patch.model ?? (patch.provider ? undefined : existing.model) });
      if (patch.runnerTarget !== undefined && patch.runnerTarget !== existing.runnerTarget) await validateRunner(existing.orgId, patch.runnerTarget, actingUserId);
      if (patch.planFirst !== undefined || patch.provider !== undefined) await validatePlanFirst(patch.provider ?? existing.provider, patch.planFirst ?? existing.planFirst);
      await validateNetwork(existing.orgId, patch.network, existing.network);
      if (patch.ownerId) await validateMembers(existing.orgId, [patch.ownerId], 'Agent owner');
      if (patch.invocationPolicy?.allowlist.length) await validateMembers(existing.orgId, patch.invocationPolicy.allowlist, 'List of people who can call the agent');
      const { disabled, network, ...fields } = patch;
      const rowPatch: repo.AgentRowPatch = { ...fields, ...(network ? { networkAccess: network.mode, networkExtraDomains: network.extraDomains } : {}) };
      if (disabled === true && !existing.disabledAt) Object.assign(rowPatch, { disabledAt: new Date().toISOString(), disabledBy: actingUserId });
      if (disabled === false && existing.disabledAt) Object.assign(rowPatch, { disabledAt: null, disabledBy: null });
      const updated = await repo.updateAgentRow(ctx.db, agentId, rowPatch);
      if (!updated) throw notFound(sm('agentNotFound'));
      await emitAgent('agent.updated', updated);
      const networkChanged = network !== undefined && (network.mode !== existing.network?.mode || !sameList(network.extraDomains, existing.network?.extraDomains ?? []));
      const safeguards = [...(['ownerId', 'invocationPolicy', 'guards'] as const).filter((k) => patch[k] !== undefined), ...(networkChanged ? (['network'] as const) : [])];
      if (safeguards.length || disabled !== undefined) {
        await ctx.audit({
          orgId: existing.orgId,
          actor: actingUserId ? { kind: 'user', id: actingUserId } : { kind: 'system' },
          action: 'agent.safeguards.updated',
          target: agentId,
          data: { fields: safeguards, ...(disabled !== undefined ? { disabled } : {}), ...(networkChanged ? { network } : {}) },
        });
      }
      return updated;
    },

    async archiveAgent(agentId: Id) {
      const existing = await repo.getAgent(ctx.db, agentId);
      if (!existing || existing.archivedAt) throw notFound(sm('agentNotFound'));
      for (const run of await repo.listRuns(ctx.db, { agentId, limit: 200, includeOwnerCommands: true })) if (run.finishedAt === null) await runs.cancel(run.id, 'The agent was deleted');
      await ctx.db`UPDATE agents SET archived_at = now(), slug = left(slug, 40) || '-deleted-' || substr(id::text, 1, 8) WHERE id = ${agentId}`;
      await ctx.bus.emit('agent.deleted', { agentId, orgId: existing.orgId }, { audience: { org: existing.orgId } });
    },

    async archiveMarketplaceAgents(orgId: Id, slug: string) {
      const rows = await ctx.db<{ id: Id }[]>`SELECT id FROM agents WHERE org_id = ${orgId} AND source = 'marketplace' AND source_slug = ${slug} AND archived_at IS NULL`;
      for (const r of rows) await service.archiveAgent(r.id);
      return rows.length;
    },

    async installFromManifest(input: { orgId: Id; manifest: Record<string, unknown>; dir?: string | null; actingUserId: Id | null }) {
      const m = agentManifestSchema.parse(input.manifest);
      let instructions = m.agent.instructions ?? '';
      if (!instructions && m.agent.instructionsFile && input.dir) {
        const file = await resolveItemFile(input.dir, m.agent.instructionsFile);
        if (!file.ok && file.reason !== 'missing') {
          ctx.log.warn({ slug: m.slug, entry: m.agent.instructionsFile, reason: file.reason }, 'agent instructionsFile is not a file inside the item directory; not installing it');
          throw badRequest(sm('instructionsfileOutsideItemDirectory'));
        }
        instructions = file.ok ? await readFile(file.path, 'utf8') : '';
      } else if (!instructions && input.dir) {
        const file = await resolveItemFile(input.dir, 'AGENT.md');
        if (file.ok) instructions = await readFile(file.path, 'utf8');
        else if (file.reason === 'outside') ctx.log.warn({ slug: m.slug, entry: 'AGENT.md' }, 'AGENT.md leaves the item directory; ignoring it');
      }
      const definition: AgentInput = {
        name: m.name,
        avatar: m.agent.avatar,
        role: m.agent.role,
        description: m.description,
        persona: m.agent.persona,
        instructions,
        model: m.agent.model,
        provider: m.agent.provider,
        skills: m.agent.skills,
        apps: m.agent.apps,
        permissions: m.agent.permissions,
      };
      const existing = await repo.findAgentFromTemplate(ctx.db, input.orgId, m.slug);
      if (existing && (existing.source !== 'marketplace' || existing.sourceSlug !== m.slug)) {
        // PLQ-629: the team already made this agent from the template in the "New agent" dialog: installing
        // the package must not add a second copy (`code-reviewer-2`), and the team's own agent keeps its settings
        ctx.log.info({ orgId: input.orgId, slug: m.slug, agentId: existing.id }, 'marketplace agent already in the team; not creating a copy');
        return existing;
      }
      if (existing) {
        const parsed = agentPatchSchema.parse({ ...definition, version: m.version });
        const updated = await repo.updateAgentRow(ctx.db, existing.id, parsed);
        await emitAgent('agent.updated', updated!);
        return updated!;
      }
      const slug = await repo.uniqueSlug(ctx.db, input.orgId, m.slug);
      return service.createAgent(input.orgId, { ...definition, slug }, input.actingUserId, { source: 'marketplace', sourceSlug: m.slug, version: m.version });
    },
  };
  return service;
}
