import {
  flowBudgetGrant,
  flowBudgetHits,
  flowBudgetSchema,
  raisedFlowBudget,
  roleAtLeast,
  tallyShare,
  tallyWindowShare,
  type DashboardDecision,
  type FlowBudget,
  type FlowBudgetAction,
  type FlowBudgetCheck,
  type FlowBudgetHit,
  type FlowBudgetState,
  type FlowBudgetStatus,
  type FlowBudgetStop,
  type FlowBudgetUsage,
  type Id,
  type OrgRole,
  type ProvidersService,
  type WindowTally,
} from '@hive/contracts';
import { randomUUID } from 'node:crypto';
import type { ModuleContext, ServerLocale, ServerMessage } from '../../sdk.ts';
import { conflict, forbidden, HttpError, notFound, renderLocalizable, renderServerMessage, sm } from '../../sdk.ts';
import { getRunLongFlow } from './decide-and-report.ts';
import { openPauseOf, pauseLink } from './limit-pause.ts';
import { createWindowReader, DEFAULT_PROVIDER } from './window-share.ts';

/**
 * PLQ-561 PR 7 (D57): the flow budget of "Decide and report" flows.
 *
 * A flow is one decide-and-report run, or every agent run that shares a flow id (the agent steps
 * of one workflow run). Its budget (`agent_run_long_flow.budget`, required to switch the mode on)
 * limits four things, counted from the flow's start (`agent_flow_budgets`, migration 264):
 * - agent decisions nobody has reviewed (`agent_run_decisions.status = 'decided'`),
 * - agent runs in the flow,
 * - the share of the payer's 5-hour window per provider (D40), summed over every window the flow
 *   spans (`tallyWindowShare`; the readings are shared with the chain brake, window-share.ts),
 * - wall time.
 * Reaching one parks the flow, like the 95 % pause (D19), which stays as it is:
 * - a chat / task run stops after the current step and waits `blocked` on a pause with reason
 *   `flow_budget` (runner.ts `#park`); it survives restarts like every open pause;
 * - a workflow asks `checkFlowBudget` before each agent step and waits `blocked` (the engine) with a
 *   `flow_budget` decision on the Dashboard.
 * Only the payer (D9) or an admin decides, in an app session: "Continue (+N)" raises every limit
 * that was reached by its grant (`raisedFlowBudget`), "End" ends the flow.
 */

interface FlowRow {
  flowId: Id;
  orgId: Id;
  payerId: Id;
  payerName: string | null;
  budget: unknown;
  startedAt: string;
  windows: Record<string, WindowTally> | null;
  status: FlowBudgetStatus;
  stop: FlowBudgetStop | null;
  parkedRunId: Id | null;
  workflowRunId: Id | null;
  decidedBy: Id | null;
  decidedAt: string | null;
}

const iso = (v: string | null): string | null => (v ? new Date(v).toISOString() : null);

/** the card / Dashboard line of one reached limit */
export function flowHitMessage(hit: FlowBudgetHit): ServerMessage {
  const provider = !hit.provider || hit.provider === DEFAULT_PROVIDER ? 'Claude' : hit.provider === 'codex' ? 'Codex' : hit.provider;
  switch (hit.limit) {
    case 'decisions':
      return sm('card.flowBudget.decisions', { used: hit.used, allowed: hit.allowed });
    case 'runs':
      return sm('card.flowBudget.runs', { used: hit.used, allowed: hit.allowed });
    case 'window':
      return sm('card.flowBudget.window', { used: hit.used, allowed: hit.allowed, provider });
    case 'duration':
      return sm('card.flowBudget.duration', { used: hit.used, allowed: hit.allowed });
  }
}

export function createFlowBudgets(ctx: ModuleContext, deps: { providers: Pick<ProvidersService, 'latestLimits' | 'limits'> }) {
  const { db } = ctx;
  const reader = createWindowReader(db, deps.providers);

  const SELECT = () => db`
    SELECT f.*, coalesce(nullif(u.name, ''), u.email) AS payer_name
    FROM agent_flow_budgets f LEFT JOIN users u ON u.id = f.payer_id`;

  async function row(flowId: Id): Promise<FlowRow | null> {
    const [r] = await db<FlowRow[]>`${SELECT()} WHERE f.flow_id = ${flowId}`;
    return r ?? null;
  }

  const budgetOf = (r: FlowRow): FlowBudget => flowBudgetSchema.parse(r.budget);

  /** The flow's row; the first call starts its clock (at its first run, when there is one). */
  async function ensure(input: { orgId: Id; flowId: Id; payerId: Id; budget: FlowBudget; workflowRunId?: Id | null }): Promise<FlowRow> {
    await db`
      INSERT INTO agent_flow_budgets (flow_id, org_id, payer_id, budget, workflow_run_id, started_at)
      VALUES (${input.flowId}, ${input.orgId}, ${input.payerId}, ${db.json(input.budget as never)}, ${input.workflowRunId ?? null},
              coalesce((SELECT min(created_at) FROM agent_run_long_flow WHERE org_id = ${input.orgId} AND flow_id = ${input.flowId}), now()))
      ON CONFLICT (flow_id) DO NOTHING`;
    const r = await row(input.flowId);
    // a flow id is a run / workflow run id: another org cannot claim it
    if (!r || r.orgId !== input.orgId) throw notFound(sm('flowNotFound'));
    return r;
  }

  /**
   * What the flow used. `providers`: the windows to read now (the run's provider); the ones the
   * flow already counts are read too. `fetch`: ask the provider when there is no stored reading
   * (only for a baseline; checks at step boundaries read the stored limits).
   */
  async function measure(r: FlowRow, providers: readonly string[], opts: { fetch?: boolean; save?: boolean } = {}): Promise<FlowBudgetUsage> {
    const [[decisions], [runs]] = await Promise.all([
      db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_run_decisions WHERE org_id = ${r.orgId} AND flow_id = ${r.flowId} AND status = 'decided'`,
      db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_run_long_flow WHERE org_id = ${r.orgId} AND flow_id = ${r.flowId}`,
    ]);
    const tallies = { ...(r.windows ?? {}) };
    const changed: Record<string, WindowTally> = {};
    const windowShares: Record<string, number | null> = {};
    for (const p of new Set([...providers, ...Object.keys(tallies)])) {
      const reading = await reader.fiveHour(r.payerId, p, { fetch: opts.fetch === true && !tallies[p] });
      if (reading && opts.save !== false) {
        const next = tallyWindowShare(tallies[p], reading);
        tallies[p] = next;
        changed[p] = next;
      }
      const t = tallies[p];
      windowShares[p] = t ? tallyShare(t) : null;
    }
    if (Object.keys(changed).length) {
      await db`UPDATE agent_flow_budgets SET windows = windows || ${db.json(changed as never)}, updated_at = now() WHERE flow_id = ${r.flowId}`;
    }
    return {
      unreviewedDecisions: decisions?.n ?? 0,
      runs: runs?.n ?? 0,
      windowShares,
      elapsedHours: Math.max(0, (Date.now() - new Date(r.startedAt).getTime()) / 3_600_000),
    };
  }

  async function view(r: FlowRow, usage?: FlowBudgetUsage): Promise<FlowBudgetState> {
    const pause = r.parkedRunId ? await openPauseOf(db, r.parkedRunId).catch(() => null) : null;
    return {
      flowId: r.flowId,
      orgId: r.orgId,
      payerId: r.payerId,
      payerName: r.payerName,
      status: r.status,
      budget: budgetOf(r),
      startedAt: new Date(r.startedAt).toISOString(),
      usage: usage ?? (await measure(r, [], { save: false })),
      stop: r.stop,
      runId: r.parkedRunId,
      pauseId: pause?.reason === 'flow_budget' ? pause.id : null,
      workflowRunId: r.workflowRunId,
      decidedBy: r.decidedBy,
      decidedAt: iso(r.decidedAt),
    };
  }

  const stopOf = (budget: FlowBudget, hits: FlowBudgetHit[]): FlowBudgetStop => ({ hits, grant: flowBudgetGrant(budget, hits), at: new Date().toISOString() });

  async function emit(flow: FlowBudgetState): Promise<void> {
    const channelId = flow.runId ? (await db<{ channelId: string | null }[]>`SELECT context ->> 'channelId' AS channel_id FROM agent_runs WHERE id = ${flow.runId}`)[0]?.channelId : null;
    const users = { users: [flow.payerId] };
    await ctx.bus.emit('agent.flow_budget.changed', { flow }, { audience: channelId ? [{ channel: channelId }, users] : users });
  }

  /** active → parked (null: it was parked or ended meanwhile) */
  async function park(flowId: Id, stop: FlowBudgetStop, where: { runId?: Id | null; workflowRunId?: Id | null }): Promise<FlowBudgetState | null> {
    const [done] = await db<{ flowId: Id }[]>`
      UPDATE agent_flow_budgets SET status = 'parked', stop = ${db.json(stop as never)}, parked_run_id = ${where.runId ?? null},
        workflow_run_id = coalesce(${where.workflowRunId ?? null}, workflow_run_id), decided_by = NULL, decided_at = NULL, updated_at = now()
      WHERE flow_id = ${flowId} AND status = 'active' RETURNING flow_id`;
    if (!done) return null;
    const flow = await view((await row(flowId))!);
    await emit(flow);
    ctx.log.info({ flowId, hits: stop.hits.map((h) => h.limit), runId: where.runId ?? null, workflowRunId: where.workflowRunId ?? null }, 'flow parked at its budget');
    return flow;
  }

  /** PLQ-485 (D42): title and body in the recipient's language; `approval` plays the decision sound */
  async function notify(userId: Id, n: { title: ServerMessage; body: ServerMessage; link: string }): Promise<void> {
    const locale = await ctx.identity.localeOf(userId);
    await ctx.bus.emit(
      'notification',
      { notification: { id: randomUUID(), kind: 'approval', title: renderLocalizable(locale, n.title), body: renderLocalizable(locale, n.body), link: n.link, createdAt: new Date().toISOString() } },
      { audience: { users: [userId] } },
    );
  }

  return {
    /**
     * The runner, at a step boundary of a run: does its flow allow it to go on? `null`: not a
     * decide-and-report run. A flow another run parked (or ended) stops this run too.
     */
    async checkRun(runId: Id, input: { payerId: Id; provider: string }): Promise<{ kind: 'ok' } | { kind: 'stop'; flowId: Id; stop: FlowBudgetStop } | { kind: 'ended'; flowId: Id } | null> {
      const lf = await getRunLongFlow(db, runId);
      if (!lf) return null;
      const r = await ensure({ orgId: lf.orgId, flowId: lf.flowId, payerId: input.payerId, budget: lf.budget });
      if (r.status === 'ended') return { kind: 'ended', flowId: r.flowId };
      if (r.status === 'parked' && r.stop) return { kind: 'stop', flowId: r.flowId, stop: r.stop };
      const usage = await measure(r, [input.provider || DEFAULT_PROVIDER], { fetch: true });
      const budget = budgetOf(r);
      const hits = flowBudgetHits(budget, usage, 0);
      return hits.length ? { kind: 'stop', flowId: r.flowId, stop: stopOf(budget, hits) } : { kind: 'ok' };
    },

    /** The runner parked a run of the flow on a `flow_budget` pause: the flow waits there. */
    async markRunParked(flowId: Id, stop: FlowBudgetStop, runId: Id): Promise<void> {
      await park(flowId, stop, { runId });
    },

    /** `AgentsService.checkFlowBudget`: before a workflow (or anything else) starts one more agent run of a flow */
    async checkStart(input: { orgId: Id; flowId: Id; payerId: Id; budget: FlowBudget; providers?: string[]; workflowRunId?: Id | null; startingRuns?: number }): Promise<FlowBudgetCheck> {
      const r = await ensure(input);
      if (r.status !== 'active') return { allowed: false, flow: await view(r) };
      const usage = await measure(r, input.providers?.length ? input.providers : [DEFAULT_PROVIDER], { fetch: true });
      const budget = budgetOf(r);
      const hits = flowBudgetHits(budget, usage, Math.max(1, input.startingRuns ?? 1));
      if (!hits.length) return { allowed: true, flow: await view(r, usage) };
      const parked = await park(r.flowId, stopOf(budget, hits), { workflowRunId: input.workflowRunId ?? null });
      if (parked) {
        const first = hits[0]!;
        await notify(r.payerId, {
          title: sm('notify.flowBudgetWorkflow'),
          body: flowHitMessage(first),
          link: parked.workflowRunId ? `/workflows/runs/${parked.workflowRunId}?flowBudget=${r.flowId}` : '/',
        });
      }
      return { allowed: false, flow: parked ?? (await view((await row(r.flowId))!)) };
    },

    async get(flowId: Id): Promise<FlowBudgetState | null> {
      const r = await row(flowId);
      return r ? view(r) : null;
    },

    /**
     * Decide a parked flow (the database part; continuing / ending a parked run is the caller's).
     * Only the payer or an admin. Returns the flow before the decision's side effects, the run that
     * waits (if any) and the budget before "Continue" (to revert when the run cannot continue).
     */
    async decide(flowId: Id, by: { userId: Id; role: OrgRole | null }, action: FlowBudgetAction): Promise<{ flow: FlowBudgetState; parkedRunId: Id | null; previous: FlowBudget }> {
      const r = await row(flowId);
      if (!r || !by.role) throw notFound(sm('flowNotFound'));
      if (r.payerId !== by.userId && !roleAtLeast(by.role, 'admin')) throw forbidden(sm('flowBudgetPayerOrAdmin'));
      if (r.status !== 'parked') throw conflict(sm('decisionAlreadyMade'));
      const previous = budgetOf(r);
      let next = previous;
      if (action === 'continue') {
        // what is reached now (decisions reviewed meanwhile no longer count); a workflow waits before a step
        const usage = await measure(r, [], { save: false });
        const hits = flowBudgetHits(previous, usage, r.parkedRunId ? 0 : 1);
        const raised = hits.length ? raisedFlowBudget(previous, hits) : previous;
        if (!raised) throw new HttpError(409, 'flow_budget_at_maximum', sm('flowBudgetAtMaximum'));
        next = raised;
      }
      const [done] = await db<{ flowId: Id }[]>`
        UPDATE agent_flow_budgets SET status = ${action === 'continue' ? 'active' : 'ended'}, budget = ${db.json(next as never)},
          decided_by = ${by.userId}, decided_at = now(), updated_at = now()
        WHERE flow_id = ${flowId} AND status = 'parked' RETURNING flow_id`;
      if (!done) throw conflict(sm('decisionAlreadyMade'));
      await ctx.audit({
        orgId: r.orgId,
        actor: { kind: 'user', id: by.userId },
        action: action === 'continue' ? 'agent.flow_budget.continued' : 'agent.flow_budget.ended',
        target: flowId,
        data: { hits: (r.stop?.hits ?? []).map((h) => h.limit), budget: { ...next }, runId: r.parkedRunId, workflowRunId: r.workflowRunId },
      });
      const flow = await view((await row(flowId))!);
      await emit(flow);
      await ctx.bus.emit('agent.flow_budget.decided', { flowId, orgId: r.orgId, workflowRunId: r.workflowRunId, action, decidedBy: by.userId });
      return { flow, parkedRunId: r.parkedRunId, previous };
    },

    /** "Continue" could not resume the waiting run: back to parked with the old budget. */
    async revert(flowId: Id, previous: FlowBudget): Promise<void> {
      await db`
        UPDATE agent_flow_budgets SET status = 'parked', budget = ${db.json(previous as never)}, decided_by = NULL, decided_at = NULL, updated_at = now()
        WHERE flow_id = ${flowId} AND status = 'active'`;
      const r = await row(flowId);
      if (r) await emit(await view(r));
    },

    /** Dashboard / Inbox: parked flows the person pays for (the payer decides; admins act from the card) */
    async decisionsFor(orgId: Id, userId: Id, locale: ServerLocale = 'en'): Promise<DashboardDecision[]> {
      const rows = await db<FlowRow[]>`${SELECT()} WHERE f.org_id = ${orgId} AND f.status = 'parked' AND f.payer_id = ${userId} ORDER BY f.updated_at DESC LIMIT 20`;
      const out: DashboardDecision[] = [];
      for (const r of rows) {
        const first = r.stop?.hits[0];
        const detail = first ? renderServerMessage(locale, flowHitMessage(first)) : undefined;
        const grant = String(r.stop?.grant ?? 0);
        if (r.parkedRunId) {
          const pause = await openPauseOf(db, r.parkedRunId);
          if (!pause || pause.reason !== 'flow_budget') continue;
          out.push({
            key: `flow_budget:${r.flowId}`,
            kind: 'flow_budget',
            title: renderServerMessage(locale, sm('notify.flowBudgetReached', { agent: pause.agentName })),
            ...(detail ? { detail } : {}),
            link: pauseLink(pause),
            createdAt: r.stop?.at ?? pause.createdAt,
            projectId: null,
            ref: { flowId: r.flowId, pauseId: pause.id, runId: pause.runId, grant, ...(first ? { limit: first.limit } : {}) },
            from: pause.agentName,
          });
        } else {
          out.push({
            key: `flow_budget:${r.flowId}`,
            kind: 'flow_budget',
            title: renderServerMessage(locale, sm('notify.flowBudgetWorkflow')),
            ...(detail ? { detail } : {}),
            link: r.workflowRunId ? `/workflows/runs/${r.workflowRunId}` : '/',
            createdAt: r.stop?.at ?? new Date().toISOString(),
            projectId: null,
            ref: { flowId: r.flowId, grant, ...(r.workflowRunId ? { workflowRunId: r.workflowRunId } : {}), ...(first ? { limit: first.limit } : {}) },
          });
        }
      }
      return out;
    },
  };
}

export type FlowBudgets = ReturnType<typeof createFlowBudgets>;
