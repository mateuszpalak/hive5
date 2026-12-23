import { z } from 'zod';
import { createA2ATokenBodySchema, roleAtLeast, type Id } from '@hive/contracts';
import { forbidden, notFound, type ModuleContext, sm, parseRequest } from '../../sdk.ts';
import type { A2ATokens } from './tokens.ts';

const agentParams = z.object({ agentId: z.string().uuid() });
const tokenParams = agentParams.extend({ tokenId: z.string().uuid() });

export function registerTokenRoutes(ctx: ModuleContext, tokens: A2ATokens): void {
  const member = { preHandler: ctx.auth.requireOrgRole('member') };

  const tokenTarget = async (agentId: Id, orgId: Id) => {
    const agent = await ctx.services.agents.getAgent(agentId);
    if (!agent || agent.orgId !== orgId) throw notFound(sm('agentNotFound'));
    return { agentId, orgId };
  };

  ctx.app.get('/exposures/:agentId/tokens', member, async (req) => {
    const { agentId } = parseRequest(agentParams, req.params);
    const org = ctx.auth.org(req);
    const target = await tokenTarget(agentId, org.id);
    return { tokens: await tokens.list(target, roleAtLeast(org.role, 'admin') ? {} : { userId: ctx.auth.user(req).id }) };
  });

  ctx.app.post('/exposures/:agentId/tokens', member, async (req, reply) => {
    const { agentId } = parseRequest(agentParams, req.params);
    const user = ctx.auth.user(req);
    if (user.client === 'api') throw forbidden();
    const target = await tokenTarget(agentId, ctx.auth.org(req).id);
    const created = await tokens.create(target, user.id, parseRequest(createA2ATokenBodySchema, req.body));
    await ctx.audit({ orgId: target.orgId, actor: { kind: 'user', id: user.id }, action: 'a2a.token.created', target: created.info.id, data: { agentId } });
    return reply.code(201).send(created);
  });

  ctx.app.delete('/exposures/:agentId/tokens/:tokenId', member, async (req, reply) => {
    const { agentId, tokenId } = parseRequest(tokenParams, req.params);
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const revoked = await tokens.revoke({ agentId, orgId: org.id }, tokenId, roleAtLeast(org.role, 'admin') ? undefined : user.id);
    if (!revoked) throw notFound();
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'a2a.token.revoked', target: tokenId, data: { agentId } });
    return reply.code(204).send();
  });
}
