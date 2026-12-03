import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FLOW_BUDGET,
  type AgentDecision,
  type AgentDecisionInput,
  type AgentRunDetails,
  type AuthTokenResponse,
  type FlowBudget,
  type FlowBudgetCheck,
  type FlowBudgetState,
  type HiveEventMap,
  type Id,
  type LimitPause,
  type LongFlowRequest,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { openPauseOf, pausedRunIds } from '../limit-pause.ts';
import { recoverRestartedRuns } from '../repo.ts';

/**
 * PLQ-561 PR 7 (D57): the flow budget. A decide-and-report run parks at a reached limit (a
 * `flow_budget` pause), a workflow asks before each agent step (`checkFlowBudget`); the payer or an
 * admin decides "Continue (+N)" or "End", in an app session.
 */

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse; // org owner (admin)
let bartek: AuthTokenResponse; // member
let cezary: AuthTokenResponse; // member
let orgId = '';
let agentId: Id;

type Handle = { runId: string; done: Promise<{ status: string }> };
const agents = () =>
  t.services.agents as unknown as {
    runAgent(id: string, o: unknown): Promise<Handle>;
    recordDecision(input: { runId: Id; decision: AgentDecisionInput }): Promise<AgentDecision>;
    checkFlowBudget(input: { orgId: Id; flowId: Id; payerId: Id; budget: FlowBudget; providers?: string[]; workflowRunId?: Id | null }): Promise<FlowBudgetCheck>;
    getFlowBudget(flowId: Id): Promise<FlowBudgetState | null>;
  };

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timeout');
}

const budget = (over: Partial<FlowBudget> = {}): FlowBudget => ({ ...DEFAULT_FLOW_BUDGET, ...over });
const longFlow = (b: FlowBudget, over: Record<string, unknown> = {}) => ({ mode: 'decide_and_report', budget: b, planFirstAtStart: false, ...over });
const startRun = (token: string, b: FlowBudget, prompt = 'long', over: Record<string, unknown> = {}) =>
  api<{ run: { id: Id } }>('POST', `/api/agents/${agentId}/runs`, token, { prompt, longFlow: longFlow(b, over) });
const runOf = async (runId: Id) => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, ala.token)).body.run;
const pauseOfRun = async (runId: Id) => (await api<{ pause: LimitPause | null }>('GET', `/api/agents/runs/${runId}/limit-pause`, ala.token)).body.pause;
const waitPause = (runId: Id) => waitFor(async () => (await pauseOfRun(runId))?.status === 'pending' && (await pauseOfRun(runId)));

const limitsAt = (provider: string, usedPercent: number, resetsInMs = 3_600_000) => ({
  provider,
  windows: [{ id: 'five_hour', label: 'Session (5 hours)', usedPercent, resetsAt: new Date(Date.now() + resetsInMs).toISOString() }],
  fetchedAt: new Date().toISOString(),
  stale: false,
});
const setLimits = (userId: Id, usedPercent: number, resetsInMs?: number, provider = 'claude') =>
  t.services.get('providers').recordLimits(userId, provider, limitsAt(provider, usedPercent, resetsInMs));

const decision = (n: number): AgentDecisionInput => ({
  source: 'request_decision',
  question: `Question ${n}?`,
  options: [
    { key: 'A', label: 'First', recommended: true },
    { key: 'B', label: 'Second' },
  ],
  chosenKey: 'A',
  reason: 'The recommended option.',
});

const notices: { kind: string; title: string; link?: string }[] = [];
const decided: HiveEventMap['agent.flow_budget.decided'][] = [];

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'dashboard'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.bus.on('notification', ({ notification }) => void notices.push(notification));
  t.bus.on('agent.flow_budget.decided', (p) => void decided.push(p));
  ala = await t.login('ala@flow.test', 'Ala');
  bartek = await t.login('bartek@flow.test', 'Bartek');
  cezary = await t.login('cezary@flow.test', 'Cezary');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  expect(await t.identity.getOrgRole(bartek.user.id, orgId)).toBe('member');
  agentId = (await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Night worker', permissions: 'full' })).body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  notices.length = 0;
  decided.length = 0;
  fakeState().connected = true;
  fakeState().sessions.length = 0;
  await setLimits(ala.user.id, 10);
  await setLimits(bartek.user.id, 10);
});

describe('a decide-and-report run parks at its flow budget', () => {
  it('unreviewed decisions: parks after the step, "Continue (+N)" raises the limit and the same run goes on', async () => {
    const run = (await startRun(ala.token, budget({ maxUnreviewedDecisions: 2 }))).body.run;
    await agents().recordDecision({ runId: run.id, decision: decision(1) });
    await agents().recordDecision({ runId: run.id, decision: decision(2) });
    const pause = await waitPause(run.id);
    expect(pause).toMatchObject({ reason: 'flow_budget', status: 'pending', payerId: ala.user.id });
    expect(pause.flowBudget).toMatchObject({ flowId: run.id, stop: { hits: [{ limit: 'decisions', used: 2, allowed: 2 }], grant: 10 } });
    expect((await runOf(run.id)).status).toBe('blocked');
    // the flow waits on this run; the payer hears about it (decision sound: `approval`) and sees a decision
    const flow = (await api<{ flow: FlowBudgetState }>('GET', `/api/agents/flow-budgets/${run.id}`, ala.token)).body.flow;
    expect(flow).toMatchObject({ status: 'parked', runId: run.id, pauseId: pause.id, usage: { unreviewedDecisions: 2, runs: 1 } });
    await waitFor(async () => notices.some((n) => n.kind === 'approval' && n.link?.includes(`limitPause=${pause.id}`)));
    const sessions = fakeState().sessions.length;

    // after_reset / hand off do not apply to a budget stop
    expect((await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'after_reset' })).status).toBe(400);
    const res = await api<{ pause: LimitPause }>('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'continue' });
    expect(res.status).toBe(200);
    expect(res.body.pause.status).toBe('continued');
    const after = (await agents().getFlowBudget(run.id))!;
    expect(after).toMatchObject({ status: 'active', budget: { maxUnreviewedDecisions: 12 }, decidedBy: ala.user.id });
    // the same session goes on to the end (the decisions are still unreviewed, but below 12)
    await waitFor(async () => (await runOf(run.id)).status === 'succeeded');
    expect(fakeState().sessions.length).toBe(sessions + 1);
  });

  it('"End" ends the flow and the run; a second decision is refused', async () => {
    const run = (await startRun(ala.token, budget({ maxUnreviewedDecisions: 1 }))).body.run;
    await agents().recordDecision({ runId: run.id, decision: decision(1) });
    const pause = await waitPause(run.id);
    const res = await api<{ flow: FlowBudgetState }>('POST', `/api/agents/flow-budgets/${run.id}/decide`, ala.token, { action: 'end' });
    expect(res.status).toBe(200);
    expect(res.body.flow.status).toBe('ended');
    expect(await waitFor(async () => (await runOf(run.id)).status === 'cancelled')).toBe(true);
    expect(await pauseOfRun(run.id)).toMatchObject({ id: pause.id, status: 'cancelled' });
    expect(decided.at(-1)).toMatchObject({ flowId: run.id, action: 'end', decidedBy: ala.user.id, workflowRunId: null });
    expect((await api('POST', `/api/agents/flow-budgets/${run.id}/decide`, ala.token, { action: 'continue' })).status).toBe(409);
  });

  it('only the payer or an admin decides, in the app (not the person behind the run, not an API token)', async () => {
    // Bartek starts and pays; Cezary is another member; Ala is an admin
    const run = (await startRun(bartek.token, budget({ maxUnreviewedDecisions: 1 }))).body.run;
    await agents().recordDecision({ runId: run.id, decision: decision(1) });
    const pause = await waitPause(run.id);
    expect((await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, cezary.token, { action: 'continue' })).status).toBe(403);
    expect((await api('POST', `/api/agents/flow-budgets/${run.id}/decide`, cezary.token, { action: 'continue' })).status).toBe(403);
    const token = await t.auth.createApiToken(bartek.user.id, 'script');
    const viaToken = await api<{ error: { key: string } }>('POST', `/api/agents/flow-budgets/${run.id}/decide`, token.token, { action: 'continue' });
    expect(viaToken.status).toBe(403);
    expect(viaToken.body.error.key).toBe('flowBudgetAppOnly');
    expect((await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, token.token, { action: 'continue' })).status).toBe(403);
    expect((await agents().getFlowBudget(run.id))!.status).toBe('parked');
    // an admin who does not pay may decide (D19)
    const res = await api<{ pause: LimitPause }>('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'cancel' });
    expect(res.status).toBe(200);
    expect((await agents().getFlowBudget(run.id))!).toMatchObject({ status: 'ended', decidedBy: ala.user.id });
  });

  it('a restart keeps the pause: the run waits for the decision, not for "Continue" of a restart', async () => {
    const run = (await startRun(ala.token, budget({ maxUnreviewedDecisions: 1 }))).body.run;
    await agents().recordDecision({ runId: run.id, decision: decision(1) });
    const pause = await waitPause(run.id);
    // what the module does at boot: open pauses are kept, the rest of the interrupted runs park
    const kept = await pausedRunIds(t.db);
    expect(kept).toContain(run.id);
    const out = await recoverRestartedRuns(t.db, kept);
    expect(out.pauseIds).toEqual([]);
    expect((await runOf(run.id)).status).toBe('blocked');
    expect(await openPauseOf(t.db, run.id)).toMatchObject({ id: pause.id, reason: 'flow_budget', status: 'pending' });
    expect((await agents().getFlowBudget(run.id))!.status).toBe('parked');
    await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'cancel' });
  });

  it('the payer sees a flow_budget decision on the Dashboard; the 95 % pause stays a limit_pause', async () => {
    const run = (await startRun(ala.token, budget({ maxUnreviewedDecisions: 1 }))).body.run;
    await agents().recordDecision({ runId: run.id, decision: decision(1) });
    const pause = await waitPause(run.id);
    type Dash = { decisions: { kind: string; ref: Record<string, string> }[] };
    const mine = (await api<Dash>('GET', '/api/dashboard', ala.token)).body.decisions;
    expect(mine.find((d) => d.ref['flowId'] === run.id)).toMatchObject({ kind: 'flow_budget', ref: { pauseId: pause.id, runId: run.id, grant: '10', limit: 'decisions' } });
    // not listed twice as a 95 % pause; nobody else (not the payer) gets it
    expect(mine.some((d) => d.kind === 'limit_pause' && d.ref['pauseId'] === pause.id)).toBe(false);
    expect((await api<Dash>('GET', '/api/dashboard', bartek.token)).body.decisions.some((d) => d.kind === 'flow_budget')).toBe(false);
    await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'cancel' });
  });

  it('"Resume after reset" chosen up front schedules the 95 % pause instead of waiting for a click', async () => {
    await setLimits(ala.user.id, 96);
    const run = (await startRun(ala.token, budget(), 'long', { resumeAfterReset: true })).body.run;
    const pause = await waitFor(async () => {
      const p = await pauseOfRun(run.id);
      return p?.status === 'scheduled' && p;
    });
    expect(pause).toMatchObject({ reason: 'limit', status: 'scheduled', decidedBy: ala.user.id });
    expect(pause.resumeAt).not.toBeNull();
    await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'cancel' });
  });
});

describe('a workflow asks before each agent step (checkFlowBudget)', () => {
  /** an agent run that joins the flow (as a workflow step would) */
  async function stepRun(flowId: Id, b: FlowBudget, agent = agentId): Promise<Id> {
    const request: LongFlowRequest = {
      settings: { mode: 'decide_and_report', budget: b, toolApprovalPolicy: 'wait', planFirstAtStart: false, resumeAfterReset: false },
      enabledBy: ala.user.id,
      via: 'app',
      flowId,
    };
    const h = await agents().runAgent(agent, { prompt: 'hi', actingUserId: ala.user.id, context: {}, longFlow: request });
    await h.done;
    return h.runId;
  }
  const check = (flowId: Id, b: FlowBudget, providers?: string[]) =>
    agents().checkFlowBudget({ orgId, flowId, payerId: ala.user.id, budget: b, workflowRunId: flowId, ...(providers ? { providers } : {}) });

  it('runs: the step over the limit parks the flow; "Continue (+N)" lets it start, the engine hears about it', async () => {
    const flowId = crypto.randomUUID();
    const b = budget({ maxRuns: 2 });
    expect((await check(flowId, b)).allowed).toBe(true);
    await stepRun(flowId, b);
    expect((await check(flowId, b)).allowed).toBe(true);
    await stepRun(flowId, b);
    const third = await check(flowId, b);
    expect(third).toMatchObject({ allowed: false, flow: { status: 'parked', workflowRunId: flowId, stop: { hits: [{ limit: 'runs', used: 3, allowed: 2 }] } } });
    // parked: every further ask waits too
    expect((await check(flowId, b)).allowed).toBe(false);
    await waitFor(async () => notices.some((n) => n.kind === 'approval' && n.link === `/workflows/runs/${flowId}?flowBudget=${flowId}`));
    const res = await api<{ flow: FlowBudgetState }>('POST', `/api/agents/flow-budgets/${flowId}/decide`, ala.token, { action: 'continue' });
    expect(res.status).toBe(200);
    expect(res.body.flow).toMatchObject({ status: 'active', budget: { maxRuns: 13 } });
    expect(decided.at(-1)).toEqual({ flowId, orgId, workflowRunId: flowId, action: 'continue', decidedBy: ala.user.id });
    expect((await check(flowId, b)).allowed).toBe(true);
  });

  it('window: counts the payer share per provider from the flow start, across two windows', async () => {
    const flowId = crypto.randomUUID();
    const b = budget({ maxWindowSharePercent: 60 });
    await setLimits(ala.user.id, 50, 3_600_000);
    await setLimits(ala.user.id, 90, 3_600_000, 'codex');
    expect((await check(flowId, b, ['claude'])).allowed).toBe(true); // baseline: 50 %
    await setLimits(ala.user.id, 80, 3_600_000);
    const same = await check(flowId, b, ['claude']);
    expect(same).toMatchObject({ allowed: true, flow: { usage: { windowShares: { claude: 30 } } } });
    // the window resets: 30 % of the first (up to its last reading) + 35 % of the second = 65 % ≥ 60 %
    await setLimits(ala.user.id, 35, 6 * 3_600_000);
    const over = await check(flowId, b, ['claude']);
    expect(over).toMatchObject({ allowed: false, flow: { status: 'parked', stop: { hits: [{ limit: 'window', provider: 'claude', used: 65, allowed: 60 }], grant: 25 } } });

    // another flow on Codex: its own baseline; Claude's use does not count there
    const codexFlow = crypto.randomUUID();
    expect((await check(codexFlow, b, ['codex'])).allowed).toBe(true); // baseline 90 %
    await setLimits(ala.user.id, 99, 3_600_000);
    const codex = await check(codexFlow, b, ['codex']);
    expect(codex).toMatchObject({ allowed: true, flow: { usage: { windowShares: { codex: 0 } } } });
    expect(codex.flow.usage.windowShares['claude']).toBeUndefined();
    await setLimits(ala.user.id, 70, 6 * 3_600_000, 'codex');
    expect(await check(codexFlow, b, ['codex'])).toMatchObject({ allowed: false, flow: { stop: { hits: [{ limit: 'window', provider: 'codex', used: 70 }] } } });
  });

  it('duration: a flow older than its limit parks; at 7 days only "End" is left', async () => {
    const flowId = crypto.randomUUID();
    const b = budget({ maxDurationHours: 2 });
    expect((await check(flowId, b)).allowed).toBe(true);
    await t.db`UPDATE agent_flow_budgets SET started_at = now() - interval '3 hours' WHERE flow_id = ${flowId}`;
    expect(await check(flowId, b)).toMatchObject({ allowed: false, flow: { stop: { hits: [{ limit: 'duration', used: 3, allowed: 2 }], grant: 7 } } });
    // Continue: max(2, 3) + 6 = 9 h
    expect((await api<{ flow: FlowBudgetState }>('POST', `/api/agents/flow-budgets/${flowId}/decide`, ala.token, { action: 'continue' })).body.flow.budget.maxDurationHours).toBe(9);

    const week = crypto.randomUUID();
    const wb = budget({ maxDurationHours: 168 });
    expect((await check(week, wb)).allowed).toBe(true);
    await t.db`UPDATE agent_flow_budgets SET started_at = now() - interval '169 hours' WHERE flow_id = ${week}`;
    expect(await check(week, wb)).toMatchObject({ allowed: false, flow: { stop: { grant: 0 } } });
    const res = await api<{ error: { code: string } }>('POST', `/api/agents/flow-budgets/${week}/decide`, ala.token, { action: 'continue' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('flow_budget_at_maximum');
    expect((await api<{ flow: FlowBudgetState }>('POST', `/api/agents/flow-budgets/${week}/decide`, ala.token, { action: 'end' })).body.flow.status).toBe('ended');
    expect((await check(week, wb)).allowed).toBe(false);
  });

  it('decisions: unreviewed decisions of every run in the flow count', async () => {
    const flowId = crypto.randomUUID();
    const b = budget({ maxUnreviewedDecisions: 2 });
    const r1 = await stepRun(flowId, b);
    const r2 = await stepRun(flowId, b);
    await agents().recordDecision({ runId: r1, decision: decision(1) });
    expect((await check(flowId, b)).allowed).toBe(true);
    const d2 = await agents().recordDecision({ runId: r2, decision: decision(2) });
    expect(await check(flowId, b)).toMatchObject({ allowed: false, flow: { stop: { hits: [{ limit: 'decisions', used: 2 }] } } });
    // a reviewed decision no longer counts: "Continue" then only reactivates the flow
    await t.db`UPDATE agent_run_decisions SET status = 'confirmed' WHERE id = ${d2.id}`;
    expect((await api<{ flow: FlowBudgetState }>('POST', `/api/agents/flow-budgets/${flowId}/decide`, ala.token, { action: 'continue' })).body.flow).toMatchObject({
      status: 'active',
      budget: { maxUnreviewedDecisions: 2 },
    });
  });

  it('a member who does not pay sees a workflow flow but cannot decide it', async () => {
    const flowId = crypto.randomUUID();
    await check(flowId, budget({ maxRuns: 1 }));
    await stepRun(flowId, budget({ maxRuns: 1 }));
    expect((await check(flowId, budget({ maxRuns: 1 }))).allowed).toBe(false);
    expect((await api('GET', `/api/agents/flow-budgets/${flowId}`, cezary.token)).status).toBe(200);
    expect((await api('POST', `/api/agents/flow-budgets/${flowId}/decide`, cezary.token, { action: 'end' })).status).toBe(403);
    expect((await api('POST', `/api/agents/flow-budgets/${crypto.randomUUID()}/decide`, ala.token, { action: 'end' })).status).toBe(404);
  });
});
