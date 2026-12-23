import { z } from 'zod';
import {
  chainBrakeDecisionSchema,
  flowBudgetDecisionSchema,
  limitPauseDecisionSchema,
  roleAtLeast,
  type FlowBudgetAction,
  type FlowBudgetState,
  type Id,
  type LimitPause,
  type OrgRole,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, conflict, forbidden, HttpError, notFound, sm, parseRequest, RequestValidationError, requirePersonInApp } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import type { ChainBrakes } from './chain-brake.ts';
import type { FlowBudgets } from './flow-budget.ts';
import { AFTER_RESET_MS, getPause, latestPauseOf, listChannelPauses, settlePause, UNKNOWN_RESET_MS } from './limit-pause.ts';
import * as repo from './repo.ts';
import type { RunManager } from './runner.ts';

const uuid = z.string().uuid('Invalid identifier');

export function registerLimitRoutes(ctx: ModuleContext, deps: { runs: RunManager; chains: ChainBrakes; flows: FlowBudgets }): void {
  const { app, auth, db } = ctx;
  const { runs, chains, flows } = deps;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };
  const access = createRunAccess(ctx);

  async function readableChannel(userId: Id, channelId: Id): Promise<void> {
    const chat = ctx.services.optional('chat');
    if (!chat || !(await chat.canRead(userId, channelId))) throw notFound(sm('channelNotFound'));
  }

  app.get('/limit-pauses/channel/:channelId', member, async (req) => {
    const { channelId } = parseRequest(z.object({ channelId: uuid }), req.params);
    const org = auth.org(req);
    await readableChannel(auth.user(req).id, channelId);
    return { pauses: await listChannelPauses(db, org.id, channelId) };
  });

  app.get('/limit-pauses/:id', member, async (req) => {
    const { id } = parseRequest(z.object({ id: uuid }), req.params);
    const org = auth.org(req);
    const user = auth.user(req);
    const pause = await getPause(db, id);
    const run = pause && pause.orgId === org.id ? await repo.getRun(db, pause.runId) : null;
    if (!pause || !run || (await access.level(user.id, run)) === 'none') throw notFound(sm('pausedWorkNotFound'));
    return { pause };
  });

  app.get('/runs/:runId/limit-pause', member, async (req) => {
    const { runId } = parseRequest(z.object({ runId: uuid }), req.params);
    const user = auth.user(req);
    const run = await repo.getRun(db, runId);
    if (!run || (await access.level(user.id, run)) === 'none') throw notFound(sm('runNotFound'));
    return { pause: await latestPauseOf(db, runId) };
  });

  app.post('/limit-pauses/:id/decide', member, async (req) => {
    const { id } = parseRequest(z.object({ id: uuid }), req.params);
    const body = parseRequest(limitPauseDecisionSchema, req.body);
    const user = requirePersonInApp(auth.user(req));
    const org = auth.org(req);
    const pause = await getPause(db, id);
    if (!pause || pause.orgId !== org.id) throw notFound(sm('pausedWorkNotFound'));
    if (pause.reason === 'flow_budget') {
      if (body.action !== 'continue' && body.action !== 'cancel') throw badRequest(sm('flowBudgetContinueOrEnd'));
      if (pause.payerId !== user.id && !roleAtLeast(org.role, 'admin')) throw forbidden(sm('flowBudgetPayerOrAdmin'));
      if (pause.status !== 'pending') throw conflict(sm('decisionAlreadyMade'));
      const action = body.action === 'continue' ? 'continue' : 'end';
      const flow = pause.flowBudget ? await flows.get(pause.flowBudget.flowId) : null;
      if (flow?.status === 'parked') await decideFlow(flow.flowId, user, org.role, action);
      else if (!(await settleFlowPause(pause, flow?.status === 'ended' ? 'end' : action, user.id))) throw conflict(sm('decisionAlreadyMade'));
      return { pause: (await getPause(db, id))! };
    }
    if (pause.actingUserId !== user.id && pause.payerId !== user.id && !roleAtLeast(org.role, 'admin')) throw forbidden(sm('decisionBelongsPersonWhoStartedAgent'));
    if (pause.status !== 'pending' && !(pause.status === 'scheduled' && body.action !== 'after_reset')) throw conflict(sm('decisionAlreadyMade'));
    if (pause.reason === 'restart' && (body.action === 'after_reset' || body.action === 'handed_off')) throw badRequest(sm('workInterruptedRestartOnlyContinuedCancelled'));
    let settled: LimitPause | null = null;
    switch (body.action) {
      case 'continue': {
        settled = await settlePause(db, id, 'continued', { by: user.id });
        if (!settled) throw conflict(sm('decisionAlreadyMade'));
        try {
          await runs.continuePaused(pause.runId, 'now', pause.reason);
        } catch (err) {
          await settlePause(db, id, pause.status, { by: null, resumeAt: pause.resumeAt, from: ['continued'] });
          throw err;
        }
        break;
      }
      case 'after_reset': {
        const at = pause.resetsAt ? new Date(new Date(pause.resetsAt).getTime() + AFTER_RESET_MS) : new Date(Date.now() + UNKNOWN_RESET_MS);
        settled = await settlePause(db, id, 'scheduled', { by: user.id, resumeAt: at.toISOString() });
        break;
      }
      case 'handed_off': {
        settled = await settlePause(db, id, 'handed_off', { by: user.id, handoffId: body.handoffId ?? null });
        if (settled) await runs.endPaused(pause.runId, 'Handed off to another person ("Hand off…")');
        break;
      }
      case 'cancel': {
        settled = await settlePause(db, id, 'cancelled', { by: user.id });
        if (settled) await runs.endPaused(pause.runId, pause.reason === 'restart' ? 'Cancelled (the work was interrupted by a restart)' : 'Cancelled (the work was paused at the limit)');
        break;
      }
    }
    if (!settled) throw conflict(sm('decisionAlreadyMade'));
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: `agent.limit_pause.${body.action}`, target: pause.runId, data: { pauseId: id } });
    const fresh = (await getPause(db, id))!;
    await runs.emitPause(fresh);
    return { pause: fresh };
  });

  async function settleFlowPause(pause: LimitPause, action: FlowBudgetAction, userId: Id): Promise<boolean> {
    if (action === 'continue') {
      const settled = await settlePause(db, pause.id, 'continued', { by: userId });
      if (!settled) return false;
      try {
        await runs.continuePaused(pause.runId, 'now', 'flow_budget');
      } catch (err) {
        await settlePause(db, pause.id, 'pending', { by: null, from: ['continued'] });
        throw err;
      }
    } else {
      const settled = await settlePause(db, pause.id, 'cancelled', { by: userId });
      if (!settled) return false;
      await runs.endPaused(pause.runId, 'Ended at the flow budget');
    }
    await ctx.audit({
      orgId: pause.orgId,
      actor: { kind: 'user', id: userId },
      action: `agent.limit_pause.${action === 'continue' ? 'continue' : 'cancel'}`,
      target: pause.runId,
      data: { pauseId: pause.id, flowId: pause.flowBudget?.flowId ?? null },
    });
    await runs.emitPause((await getPause(db, pause.id))!);
    return true;
  }

  async function decideFlow(flowId: Id, user: { id: Id; client?: string }, role: OrgRole | null, action: FlowBudgetAction): Promise<FlowBudgetState> {
    requirePersonInApp(user, sm('flowBudgetAppOnly'));
    const decided = await flows.decide(flowId, { userId: user.id, role }, action);
    const waiting = await db<{ id: Id }[]>`
      SELECT id FROM agent_run_pauses WHERE flow_id = ${flowId} AND reason = 'flow_budget' AND status = 'pending' ORDER BY created_at`;
    for (const w of waiting) {
      const pause = await getPause(db, w.id);
      if (!pause) continue;
      try {
        await settleFlowPause(pause, action, user.id);
      } catch (err) {
        if (action === 'continue' && pause.runId === decided.parkedRunId) await flows.revert(flowId, decided.previous);
        throw err;
      }
    }
    return (await flows.get(flowId)) ?? decided.flow;
  }

  async function readableFlow(flowId: Id, user: { id: Id }, org: { id: Id; role: OrgRole | null }): Promise<FlowBudgetState> {
    const flow = await flows.get(flowId);
    if (!flow || flow.orgId !== org.id) throw notFound(sm('flowNotFound'));
    if (flow.payerId === user.id || (org.role && roleAtLeast(org.role, 'admin')) || flow.workflowRunId) return flow;
    const run = flow.runId ? await repo.getRun(db, flow.runId) : null;
    if (run && (await access.canRead(user.id, run))) return flow;
    throw notFound(sm('flowNotFound'));
  }

  app.get('/flow-budgets/:flowId', member, async (req) => {
    const { flowId } = parseRequest(z.object({ flowId: uuid }), req.params);
    return { flow: await readableFlow(flowId, auth.user(req), auth.org(req)) };
  });

  app.post('/flow-budgets/:flowId/decide', member, async (req) => {
    const { flowId } = parseRequest(z.object({ flowId: uuid }), req.params);
    const body = parseRequest(flowBudgetDecisionSchema, req.body);
    const org = auth.org(req);
    const flow = await flows.get(flowId);
    if (!flow || flow.orgId !== org.id) throw notFound(sm('flowNotFound'));
    return { flow: await decideFlow(flowId, auth.user(req), org.role, body.action) };
  });

  app.get('/chain-brakes/channel/:channelId', member, async (req) => {
    const { channelId } = parseRequest(z.object({ channelId: uuid }), req.params);
    const org = auth.org(req);
    await readableChannel(auth.user(req).id, channelId);
    return { brakes: await chains.listChannel(org.id, channelId) };
  });

  app.get('/chain-brakes/:id', member, async (req) => {
    const { id } = parseRequest(z.object({ id: uuid }), req.params);
    const org = auth.org(req);
    const brake = await chains.get(id);
    if (!brake || brake.orgId !== org.id) throw notFound(sm('notFound'));
    await readableChannel(auth.user(req).id, brake.channelId);
    return { brake };
  });

  app.post('/chain-brakes/:id/decide', member, async (req) => {
    const { id } = parseRequest(z.object({ id: uuid }), req.params);
    const body = parseRequest(chainBrakeDecisionSchema, req.body);
    const user = requirePersonInApp(auth.user(req));
    const org = auth.org(req);
    const brake = await chains.get(id);
    if (!brake || brake.orgId !== org.id) throw notFound(sm('notFound'));
    return { brake: await chains.decide(id, user.id, org.role, body.action) };
  });

  app.get('/chain-settings', member, async (req) => {
    const org = auth.org(req);
    const { channelId } = parseRequest(z.object({ channelId: uuid.optional() }), req.query);
    const settings = await chains.settings(org.id);
    return { settings, ...(channelId ? { effective: await chains.limitsFor(org.id, channelId) } : {}) };
  });

  app.put('/chain-settings', admin, async (req) => {
    const org = auth.org(req);
    try {
      await chains.saveSettings(org.id, requirePersonInApp(auth.user(req), sm('autonomyPersonInAppOnly')).id, req.body);
    } catch (err) {
      if (err instanceof RequestValidationError) throw new HttpError(400, 'invalid_settings', sm('invalidAutonomySettings'));
      throw err;
    }
    return { settings: await chains.settings(org.id) };
  });
}
