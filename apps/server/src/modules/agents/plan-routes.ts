import { z } from 'zod';
import { planApprovedPrompt, planFirstChannelSchema, planRevisionPrompt, roleAtLeast, runPlanDecisionSchema, type Id, type OrgRole, type RunPlan } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';
import { conflict, forbidden, HttpError, notFound } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import { channelPlanFirst, getPlan, listChannelPlans, listRunPlans, reopenPlan, setChannelPlanFirst, settlePlan } from './plans.ts';
import * as repo from './repo.ts';
import type { RunManager } from './runner.ts';

const uuid = z.string().uuid('Invalid identifier');

/**
 * PLQ-433 "Plan first" routes (mounted at /api/agents, D35):
 * - `GET /plans/channel/:channelId` — plan cards of a conversation (readers of the conversation)
 * - `GET /runs/:runId/plans` — every version of a run's plan (run page history)
 * - `GET /plans/:id`
 * - `POST /plans/:id/decide {action: approve | revise | reject, version, feedback? | reason?}`
 * - `GET /plan-first/channels/:channelId`, `PUT … {planFirst}` — the conversation's default
 *
 * Deciding: the person behind the run, or an admin who may read the run — always in an app
 * session (personal API tokens: scripts, MCP, agents are refused), and only the latest version.
 */
export function registerPlanRoutes(ctx: ModuleContext, deps: { runs: RunManager }): void {
  const { app, auth, db } = ctx;
  const { runs } = deps;
  const member = { preHandler: auth.requireOrgRole('member') };
  const access = createRunAccess(ctx);

  async function readableChannel(userId: Id, channelId: Id): Promise<void> {
    const chat = ctx.services.optional('chat');
    if (!chat || !(await chat.canRead(userId, channelId))) throw notFound('Channel not found');
  }

  /** the plan, when the viewer may read its run */
  async function readablePlan(req: FastifyRequest): Promise<{ plan: RunPlan; run: NonNullable<Awaited<ReturnType<typeof repo.getRun>>> }> {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const plan = await getPlan(db, id);
    const run = plan && plan.orgId === auth.org(req).id ? await repo.getRun(db, plan.runId) : null;
    if (!plan || !run || !(await access.canRead(auth.user(req).id, run))) throw notFound('Plan not found');
    return { plan, run };
  }

  function assertDecider(plan: RunPlan, user: { id: Id; client: string }, role: OrgRole): void {
    if (user.client === 'api') throw forbidden('A plan is approved by a person in the Hive5 app; an API token (script, MCP, agent) cannot make this decision');
    if (plan.actingUserId !== user.id && !roleAtLeast(role, 'admin')) throw forbidden('The plan is decided by the person who started the agent, or an admin');
  }

  app.get('/plans/channel/:channelId', member, async (req) => {
    const { channelId } = z.object({ channelId: uuid }).parse(req.params);
    await readableChannel(auth.user(req).id, channelId);
    return { plans: await listChannelPlans(db, auth.org(req).id, channelId) };
  });

  app.get('/runs/:runId/plans', member, async (req) => {
    const { runId } = z.object({ runId: uuid }).parse(req.params);
    const run = await repo.getRun(db, runId);
    if (!run || run.orgId !== auth.org(req).id || !(await access.canRead(auth.user(req).id, run))) throw notFound('Run not found');
    return { plans: await listRunPlans(db, runId) };
  });

  app.get('/plans/:id', member, async (req) => ({ plan: (await readablePlan(req)).plan }));

  app.post('/plans/:id/decide', member, async (req) => {
    const { plan } = await readablePlan(req);
    const body = runPlanDecisionSchema.parse(req.body);
    const user = auth.user(req);
    const org = auth.org(req);
    assertDecider(plan, user, org.role);
    if (plan.status !== 'pending') throw new HttpError(409, 'plan_not_waiting', 'This plan is no longer waiting for a decision');
    if (body.version !== plan.version) throw conflict(`The decision is about version ${body.version}, but the latest is version ${plan.version}; refresh the card`);

    let settled: RunPlan | null;
    switch (body.action) {
      case 'approve': {
        settled = await settlePlan(db, plan.id, 'approved', { by: user.id });
        if (!settled) throw new HttpError(409, 'plan_not_waiting', 'This plan is no longer waiting for a decision');
        await runs.continuePlan(plan.runId, { phase: 'approved', prompt: planApprovedPrompt(plan.version) }).catch(async (err: unknown) => {
          await reopenPlan(db, plan.id);
          throw err;
        });
        break;
      }
      case 'revise': {
        settled = await settlePlan(db, plan.id, 'revision_requested', { by: user.id, feedback: body.feedback });
        if (!settled) throw new HttpError(409, 'plan_not_waiting', 'This plan is no longer waiting for a decision');
        await runs.continuePlan(plan.runId, { phase: 'planning', prompt: planRevisionPrompt(plan.version, body.feedback) }).catch(async (err: unknown) => {
          await reopenPlan(db, plan.id);
          throw err;
        });
        break;
      }
      case 'reject': {
        settled = await settlePlan(db, plan.id, 'rejected', { by: user.id, feedback: body.reason ?? null });
        if (!settled) throw new HttpError(409, 'plan_not_waiting', 'This plan is no longer waiting for a decision');
        await runs.endPaused(plan.runId, body.reason ? `Plan rejected: ${body.reason}` : 'Plan rejected');
        break;
      }
    }
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: `agent.plan.${body.action}`, target: plan.runId, data: { planId: plan.id, version: plan.version } });
    const fresh = (await getPlan(db, plan.id))!;
    await runs.emitPlan(fresh);
    return { plan: fresh };
  });

  app.get('/plan-first/channels/:channelId', member, async (req) => {
    const { channelId } = z.object({ channelId: uuid }).parse(req.params);
    await readableChannel(auth.user(req).id, channelId);
    return { setting: await channelPlanFirst(db, auth.org(req).id, channelId) };
  });

  // anyone who may write in the conversation sets its default (it only decides whether agents plan first there)
  app.put('/plan-first/channels/:channelId', member, async (req) => {
    const { channelId } = z.object({ channelId: uuid }).parse(req.params);
    const body = planFirstChannelSchema.parse(req.body);
    const user = auth.user(req);
    const org = auth.org(req);
    const chat = ctx.services.optional('chat');
    const channel = chat ? await chat.getChannel(channelId).catch(() => null) : null;
    if (!chat || !channel || channel.orgId !== org.id || !(await chat.canWrite(user.id, channelId))) throw notFound('Channel not found');
    const setting = await setChannelPlanFirst(db, { orgId: org.id, channelId, planFirst: body.planFirst, by: user.id });
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'agent.plan_first.channel', target: channelId, data: { planFirst: body.planFirst } });
    await ctx.bus.emit('agent.plan_first.channel_changed', { orgId: org.id, setting }, { audience: { channel: channelId } });
    return { setting };
  });
}
