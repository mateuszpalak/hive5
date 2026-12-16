import type { Id, OrgRole } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { createAgentsService } from './service.ts';
import { agentCreateExtrasSchema, type AgentDetails } from './types.ts';
import { parseRequest } from '../../sdk.ts';

export interface AgentCreator {
  orgId: Id;
  userId: Id;
  role: OrgRole;
}

async function recordTemplateInstall(ctx: ModuleContext, creator: AgentCreator, slug: string): Promise<void> {
  const marketplace = ctx.services.optional('marketplace');
  if (!marketplace) return;
  try {
    await marketplace.install({ orgId: creator.orgId, kind: 'agent', slug, actingUserId: creator.userId, actor: { id: creator.userId, role: creator.role } });
  } catch (err) {
    ctx.log.warn({ err, orgId: creator.orgId, slug }, 'agent made from a template; recording the marketplace installation failed');
  }
}

export async function createAgentFromBody(ctx: ModuleContext, service: ReturnType<typeof createAgentsService>, creator: AgentCreator, body: unknown): Promise<AgentDetails> {
  const { template, copy } = parseRequest(agentCreateExtrasSchema, body ?? {});
  const agent = await service.createAgent(creator.orgId, body as never, creator.userId, template ? { source: 'custom', sourceSlug: template, copy: copy === true } : undefined);
  if (template) await recordTemplateInstall(ctx, creator, template);
  return agent;
}
