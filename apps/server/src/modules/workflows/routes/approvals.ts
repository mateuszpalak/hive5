import { z } from 'zod';
import { GATE_COMMENT_MAX, roleAtLeast } from '@hive/contracts';
import { badRequest, forbidden, notFound, routeParams, sm, parseRequest, requirePersonInApp } from '../../../sdk.ts';
import * as store from '../store.ts';
import { nodeParams, uuid, type WorkflowRoutes } from './context.ts';

const decisionBody = z.object({
  decision: z.enum(['approve', 'reject']),
  comment: z.string().max(GATE_COMMENT_MAX).optional(),
  checkedCriteria: z.array(z.string().max(20)).max(50).optional(),
});

const criterionBody = z.object({ itemId: z.string().min(1).max(20), checked: z.boolean() });

export function registerApprovalRoutes(rt: WorkflowRoutes): void {
  const { ctx, mod, member, loadRun, runDetail } = rt;
  const { app, auth } = ctx;

  app.get('/approvals/pending', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const q = parseRequest(z.object({ all: z.coerce.boolean().optional() }), req.query);
    const all = q.all === true && (org.role === 'admin' || org.role === 'owner');
    return { approvals: await store.listPendingApprovals(ctx.db, org.id, { userId: user.id, all }) };
  });

  app.get('/gates', member, async (req) => {
    const org = auth.org(req);
    const q = parseRequest(z.object({ taskId: uuid.optional(), repo: z.string().max(200).optional(), number: z.coerce.number().int().min(1).optional() }), req.query);
    if (q.taskId) return { gates: await mod.engine.gateCardsForTask(org.id, q.taskId) };
    if (q.repo && q.number) return { gates: await mod.engine.gateCardsForPullRequest(org.id, q.repo, q.number) };
    throw badRequest(sm('giveTaskidRepoNumber'));
  });

  app.post('/runs/:runId/approvals/:nodeId', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const user = requirePersonInApp(auth.user(req));
    await loadRun(req, runId);
    const body = parseRequest(decisionBody, req.body);
    await mod.engine.approveGate({
      runId,
      nodeId,
      decision: body.decision,
      ...(body.comment ? { comment: body.comment } : {}),
      ...(body.checkedCriteria ? { checkedCriteria: body.checkedCriteria } : {}),
      actingUserId: user.id,
    });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/approvals/:nodeId/criteria', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const user = requirePersonInApp(auth.user(req));
    await loadRun(req, runId);
    const body = parseRequest(criterionBody, req.body);
    await mod.engine.setGateCriterion({ runId, nodeId, itemId: body.itemId, checked: body.checked, actingUserId: user.id });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/approvals/:nodeId/agent', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const user = auth.user(req);
    const org = auth.org(req);
    await loadRun(req, runId);
    const body = parseRequest(z.object({ agentId: z.string().uuid(), decision: z.enum(['approve', 'reject']), comment: z.string().max(4000).optional() }), req.body);
    const agent = await ctx.services
      .optional('agents')
      ?.getAgent(body.agentId)
      .catch(() => null);
    if (!agent || agent.orgId !== org.id) throw notFound(sm('agentNotFound'));
    const ownerId = agent.ownerId ?? agent.authorId ?? null;
    if (ownerId !== user.id && !roleAtLeast(org.role, 'admin')) throw forbidden(sm('onlyAgentOwnerAdminRecordAgent'));
    await mod.engine.decideGateAsAgent({ runId, nodeId, agentId: agent.id, decision: body.decision, ...(body.comment ? { comment: body.comment } : {}) });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/approvals/:nodeId/rules/refresh', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    await loadRun(req, runId);
    await mod.engine.refreshGate({ runId, nodeId, freshCi: true });
    return runDetail(req, runId);
  });
}
