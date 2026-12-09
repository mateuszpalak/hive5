import { z } from 'zod';
import type { A2AService, Agent, ExposedAgentView, Id, RemoteAgent, RemoteAgentTask, SendToRemoteAgentInput } from '@hive/contracts';
import type { ToolDefinition } from '@hive/plugin-sdk';
import { HttpError, notFound, type ModuleContext, sm } from '../../sdk.ts';
import { cardToJson } from './card.ts';
import type { RemoteAgents } from './remote.ts';
import * as repo from './repo.ts';
import { a2aOn, advertisedSkills, buildCardFor, cardUrl, endpointUrl } from './server.ts';
import { remoteAgentTools } from './tools.ts';

export type { ExposedAgentView } from '@hive/contracts';

const skillSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9._-]{0,62}$/, 'Identifier: lowercase letters, digits, dots, hyphens'),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(''),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  examples: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
});

export const exposureBodySchema = z.object({
  enabled: z.boolean().optional(),
  cardPublic: z.boolean().optional(),
  skills: z.array(skillSchema).max(50).nullable().optional(),
});

declare module '@hive/contracts' {
  interface A2AService {
    /**
     * agent tools `list_remote_agents` / `delegate_to_remote_agent` for runs in this org (server
     * only; tool definitions come from @hive/plugin-sdk, which contracts do not depend on)
     */
    agentTools(orgId: Id): ToolDefinition[];
  }
}

export interface A2AServiceImpl extends A2AService {
  listRemoteAgents(orgId: Id): Promise<RemoteAgent[]>;
  listExposures(orgId: Id): Promise<ExposedAgentView[]>;
  setExposure(agentId: Id, actingUserId: Id, body: unknown): Promise<ExposedAgentView>;
  /** v1.0 card JSON of a Hive5 agent (published or not, preview) */
  previewCard(agentId: Id): Promise<Record<string, unknown>>;
  remote: RemoteAgents;
}

export function createA2AService(ctx: ModuleContext, remote: RemoteAgents): A2AServiceImpl {
  const orgOf = async (orgId: Id) => {
    const org = await repo.orgById(ctx.db, orgId);
    if (!org) throw notFound(sm('organizationNotFound'));
    return org;
  };

  const view = async (org: { slug: string }, agent: Agent, exposure: repo.Exposure | null): Promise<ExposedAgentView> => ({
    agentId: agent.id,
    slug: agent.slug,
    name: agent.name,
    avatar: agent.avatar,
    role: agent.role,
    published: Boolean(exposure?.enabled),
    cardPublic: exposure?.cardPublic ?? true,
    customSkills: exposure?.skills ?? null,
    skills: await advertisedSkills(ctx, agent, exposure?.skills ?? null),
    cardUrl: cardUrl(ctx.config.baseUrl, org.slug, agent.slug),
    endpointUrl: endpointUrl(ctx.config.baseUrl, org.slug, agent.slug),
    updatedAt: exposure?.updatedAt ?? null,
  });

  const assertOn = async (orgId: Id) => {
    if (!(await a2aOn(ctx, orgId))) throw new HttpError(404, 'module_off', sm('moduleOff', { module: 'a2a' }), { module: 'a2a' });
  };

  const loadAgent = async (agentId: Id): Promise<Agent> => {
    const agent = await ctx.services.agents.getAgent(agentId);
    if (!agent || (agent as Agent & { archivedAt?: string | null }).archivedAt) throw notFound(sm('agentNotFound'));
    return agent;
  };

  const service: A2AServiceImpl = {
    remote,
    listRemoteAgents: (orgId) => remote.list(orgId),
    async getRemoteAgent(id) {
      const a = await remote.get(id);
      return a ? repo.toPublic(a) : null;
    },
    async getRemoteAgentBySlug(orgId, slug) {
      const a = await repo.getRemoteAgentBySlug(ctx.db, orgId, slug);
      return a ? repo.toPublic(a) : null;
    },
    async send(input: SendToRemoteAgentInput): Promise<RemoteAgentTask> {
      // PLQ-640 (D86): a workflow step or another module cannot call out while a2a is off in the org
      const agent = await remote.get(input.remoteAgentId);
      if (agent) await assertOn(agent.orgId);
      return remote.send(input);
    },
    cancel: (taskId, actingUserId) => remote.cancel(taskId, actingUserId),
    agentTools: (orgId) => remoteAgentTools(ctx, remote, orgId),
    async mentionables(orgId) {
      if (!(await a2aOn(ctx, orgId))) return [];
      return (await repo.listRemoteAgents(ctx.db, orgId)).filter((a) => a.enabled).map((a) => ({ id: a.id, slug: a.slug, name: a.name, description: a.card?.description ?? '' }));
    },

    async listExposures(orgId) {
      const org = await orgOf(orgId);
      const agents = (await ctx.services.agents.listAgents(orgId)).filter((a) => !(a as Agent & { archivedAt?: string | null }).archivedAt);
      const exposures = new Map((await repo.listExposures(ctx.db, orgId)).map((e) => [e.agentId, e]));
      return Promise.all(agents.map((a) => view(org, a, exposures.get(a.id) ?? null)));
    },

    async setExposure(agentId, actingUserId, rawBody) {
      const body = exposureBodySchema.parse(rawBody);
      const agent = await loadAgent(agentId);
      await ctx.auth.assertOrgRole(actingUserId, agent.orgId, 'admin');
      const exposure = await repo.upsertExposure(ctx.db, {
        agentId,
        orgId: agent.orgId,
        actingUserId,
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.cardPublic !== undefined ? { cardPublic: body.cardPublic } : {}),
        ...(body.skills !== undefined ? { skills: body.skills } : {}),
      });
      await ctx.audit({
        orgId: agent.orgId,
        actor: { kind: 'user', id: actingUserId },
        action: exposure.enabled ? 'a2a.agent.published' : 'a2a.agent.unpublished',
        target: agentId,
        data: { name: agent.name, cardPublic: exposure.cardPublic },
      });
      return view(await orgOf(agent.orgId), agent, exposure);
    },

    async previewCard(agentId) {
      const agent = await loadAgent(agentId);
      const org = await orgOf(agent.orgId);
      const exposure = (await repo.getExposure(ctx.db, agentId)) ?? {
        agentId,
        orgId: agent.orgId,
        enabled: false,
        cardPublic: true,
        skills: null,
        createdBy: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      return cardToJson(await buildCardFor(ctx, { org, agent, exposure }));
    },
  };
  return service;
}
