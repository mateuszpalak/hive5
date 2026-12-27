import { z } from 'zod';
import { agentPendingAccessSchema, decideAgentAccessBodySchema, roleAtLeast, samePendingAccess, withPendingAccess, type AgentResponse } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { conflict, forbidden, notFound, parseRequest, routeParams, sm } from '../../sdk.ts';
import { liveAgent } from './live-agent.ts';
import { agentOwnerId } from './policy.ts';
import * as repo from './repo.ts';

const agentParams = z.object({ agentId: z.string().uuid('Invalid identifier') });

export function registerPendingAccessRoutes(ctx: ModuleContext): void {
  const { app, auth, db } = ctx;

  app.post('/:agentId/pending-access', { preHandler: auth.requireUser }, async (req) => {
    const { agentId } = routeParams(req, agentParams);
    const user = auth.user(req);
    const agent = await repo.getAgent(db, agentId);
    const role = agent && !agent.archivedAt ? await auth.getOrgRole(user.id, agent.orgId) : null;
    if (!agent || !role) throw notFound(sm('agentNotFound'));
    if (user.client === 'api') throw forbidden(sm('agentAccessDecidedInApp'));
    const ownerId = agentOwnerId(agent);
    const mayDecide = ownerId ? ownerId === user.id : roleAtLeast(role, 'admin');
    if (!mayDecide) throw forbidden(sm('agentAccessDecidedByOwner'));
    const { decision, pending } = parseRequest(decideAgentAccessBodySchema, req.body);

    const updated = await db.begin(async (tx) => {
      const [locked] = await tx<{ pendingAccess: unknown }[]>`SELECT pending_access FROM agents WHERE id = ${agentId} FOR UPDATE`;
      const stored = agentPendingAccessSchema.safeParse(locked?.pendingAccess);
      if (!stored.success || !samePendingAccess(stored.data, pending)) throw conflict(sm('agentAccessRequestChanged'));
      const current = await liveAgent(tx, agentId, 'edit');
      return repo.updateAgentRow(tx, agentId, { ...(decision === 'accept' ? withPendingAccess(current, stored.data) : {}), pendingAccess: null });
    });
    if (!updated) throw notFound(sm('agentNotFound'));
    await ctx.bus.emit('agent.updated', { agent: updated }, { audience: { org: updated.orgId } });
    await ctx.audit({
      orgId: updated.orgId,
      actor: { kind: 'user', id: user.id },
      action: decision === 'accept' ? 'agent.access.accepted' : 'agent.access.dismissed',
      target: agentId,
      data: { version: pending.version, permissions: pending.permissions, skills: pending.skills, apps: pending.apps },
    });
    return { agent: updated } satisfies AgentResponse;
  });
}
