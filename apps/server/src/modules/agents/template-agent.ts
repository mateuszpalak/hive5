import { isDeepStrictEqual } from 'node:util';
import type { AgentPermissionMode, Id, OrgRole } from '@hive/contracts';
import type { AuthUser, ModuleContext } from '../../sdk.ts';
import type { createAgentsService } from './service.ts';
import { agentCreateExtrasSchema, agentInputSchema, agentPatchSchema, type AgentDetails, type AgentPatch } from './types.ts';
import { parseRequest, requirePersonInApp, sm } from '../../sdk.ts';

export interface AgentCreator {
  orgId: Id;
  user: Pick<AuthUser, 'id' | 'client'>;
  role: OrgRole;
}

const PERMISSION_WIDTH: Record<AgentPermissionMode, number> = { read_only: 0, ask_first: 1, full: 2 };

type Reach = Pick<AgentDetails, 'permissions'> & Partial<Pick<AgentDetails, 'planFirst' | 'network'>>;

const NEW_AGENT_REACH: Reach = { permissions: 'ask_first' };

function widensReach(before: Reach, after: Pick<AgentPatch, 'permissions' | 'planFirst' | 'network'>): boolean {
  return (
    (after.permissions !== undefined && PERMISSION_WIDTH[after.permissions] > PERMISSION_WIDTH[before.permissions]) ||
    (after.planFirst === false && before.planFirst === true) ||
    (after.network !== undefined && after.network.mode !== 'allowlist' && !isDeepStrictEqual(after.network, before.network))
  );
}

export function agentPatchBy(user: AuthUser, agent: AgentDetails, body: unknown): AgentPatch {
  const patch = parseRequest(agentPatchSchema, body ?? {});
  if (widensReach(agent, patch)) requirePersonInApp(user, sm('autonomyPersonInAppOnly'));
  return patch;
}

async function recordTemplateInstall(ctx: ModuleContext, creator: AgentCreator, slug: string): Promise<void> {
  const marketplace = ctx.services.optional('marketplace');
  if (!marketplace) return;
  try {
    await marketplace.install({ orgId: creator.orgId, kind: 'agent', slug, actingUserId: creator.user.id, actor: { id: creator.user.id, role: creator.role } });
  } catch (err) {
    ctx.log.warn({ err, orgId: creator.orgId, slug }, 'agent made from a template; recording the marketplace installation failed');
  }
}

export async function createAgentFromBody(ctx: ModuleContext, service: ReturnType<typeof createAgentsService>, creator: AgentCreator, body: unknown): Promise<AgentDetails> {
  const { template, copy } = parseRequest(agentCreateExtrasSchema, body ?? {});
  if (widensReach(NEW_AGENT_REACH, parseRequest(agentInputSchema, body))) requirePersonInApp(creator.user, sm('autonomyPersonInAppOnly'));
  const agent = await service.createAgent(creator.orgId, body as never, creator.user.id, template ? { source: 'custom', sourceSlug: template, copy: copy === true } : undefined);
  if (template) await recordTemplateInstall(ctx, creator, template);
  return agent;
}
