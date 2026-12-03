import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_FLOW_BUDGET, agentDecisionSchema, type AgentDecision, type AgentDecisionInput, type AuthTokenResponse, type HiveEventMap, type Id, type RunDecisionsResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/** PLQ-561 (D57) "Decide and report": who may switch it on, storage of the settings and of agent decisions. */

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse; // first user: org owner (admin)
let bartek: AuthTokenResponse; // member
let cezary: AuthTokenResponse; // member
let orgId = '';
let agentId = '';

type Handle = { runId: string; done: Promise<{ status: string }> };
const agents = () =>
  t.services.agents as unknown as {
    runAgent(id: string, o: unknown): Promise<Handle>;
    recordDecision(input: { runId: Id; decision: AgentDecisionInput }): Promise<AgentDecision>;
    listDecisions(q: { runId: Id } | { orgId: Id; flowId: Id }): Promise<AgentDecision[]>;
    getRunLongFlow(runId: Id): Promise<unknown>;
  };

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const longFlow = (over: Record<string, unknown> = {}) => ({ mode: 'decide_and_report', budget: { ...DEFAULT_FLOW_BUDGET }, planFirstAtStart: false, ...over });
const startRun = (token: string, body: Record<string, unknown>) =>
  api<{ run: { id: Id; planPhase?: string | null }; error?: { code: string; key?: string } }>('POST', `/api/agents/${agentId}/runs`, token, { prompt: 'work long', ...body });
const runCount = async () => Number((await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_runs WHERE agent_id = ${agentId}`)[0]!.n);
const longFlowRow = async (runId: Id) =>
  (await t.db<{ runId: Id; flowId: Id; enabledBy: Id; toolApprovalPolicy: string; planFirstAtStart: boolean; budget: unknown }[]>`SELECT * FROM agent_run_long_flow WHERE run_id = ${runId}`)[0] ??
  null;

const decision = (over: Partial<AgentDecisionInput> = {}): AgentDecisionInput => ({
  source: 'request_decision',
  question: 'Which library for dates?',
  options: [
    { key: 'A', label: 'date-fns', recommended: true },
    { key: 'B', label: 'luxon' },
  ],
  chosenKey: 'A',
  reason: 'Already a dependency; tree-shakeable.',
  checkpoint: { turn: 3 },
  ...over,
});

const recorded: HiveEventMap['agent.decision.recorded'][] = [];
const changed: HiveEventMap['agent.decision.changed'][] = [];

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.bus.on('agent.decision.recorded', (p) => void recorded.push(p));
  t.bus.on('agent.decision.changed', (p) => void changed.push(p));
  ala = await t.login('ala@dar.test', 'Ala');
  bartek = await t.login('bartek@dar.test', 'Bartek');
  cezary = await t.login('cezary@dar.test', 'Cezary');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  expect((await t.identity.getOrgRole(ala.user.id, orgId)) === 'owner' || (await t.identity.getOrgRole(ala.user.id, orgId)) === 'admin').toBe(true);
  expect(await t.identity.getOrgRole(bartek.user.id, orgId)).toBe('member');
  const res = await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Long runner' });
  agentId = res.body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  recorded.length = 0;
  changed.length = 0;
  fakeState().connected = true;
});

describe('switching "Decide and report" on', () => {
  it('the person starting a manual run (the payer) switches it on in an app session; the settings are stored', async () => {
    const res = await startRun(bartek.token, { longFlow: longFlow({ toolApprovalPolicy: 'refuse_after_15m' }) });
    expect(res.status).toBe(201);
    const row = await longFlowRow(res.body.run.id);
    expect(row).toMatchObject({ flowId: res.body.run.id, enabledBy: bartek.user.id, toolApprovalPolicy: 'refuse_after_15m', planFirstAtStart: false });
    expect(row!.budget).toEqual(DEFAULT_FLOW_BUDGET);
    const view = await api<RunDecisionsResponse>('GET', `/api/agents/runs/${res.body.run.id}/decisions`, bartek.token);
    expect(view.status).toBe(200);
    expect(view.body.decisionMode).toBe('decide_and_report');
    expect(view.body.longFlow).toMatchObject({ mode: 'decide_and_report', toolApprovalPolicy: 'refuse_after_15m', budget: DEFAULT_FLOW_BUDGET });
    expect(view.body.decisions).toEqual([]);
  });

  it('tool approvals wait by default', async () => {
    const res = await startRun(bartek.token, { longFlow: longFlow() });
    expect(res.status).toBe(201);
    expect((await longFlowRow(res.body.run.id))!.toolApprovalPolicy).toBe('wait');
  });

  it('refuses a personal API token, and creates no run', async () => {
    const before = await runCount();
    const token = await t.auth.createApiToken(bartek.user.id, 'script');
    const res = await startRun(token.token, { longFlow: longFlow() });
    expect(res.status).toBe(403);
    expect(res.body.error?.key).toBe('decideAndReportApiToken');
    expect(await runCount()).toBe(before);
    // switching off (`ask`) is always allowed, also with a token
    const ask = await startRun(token.token, { longFlow: { mode: 'ask' } });
    expect(ask.status).toBe(201);
    expect(await longFlowRow(ask.body.run.id)).toBeNull();
  });

  it('requires a complete, bounded budget', async () => {
    const before = await runCount();
    expect((await startRun(bartek.token, { longFlow: { mode: 'decide_and_report', planFirstAtStart: false } })).status).toBe(400);
    expect((await startRun(bartek.token, { longFlow: longFlow({ budget: { ...DEFAULT_FLOW_BUDGET, maxDurationHours: 7 * 24 + 1 } }) })).status).toBe(400);
    expect((await startRun(bartek.token, { longFlow: longFlow({ budget: { maxRuns: 50 } }) })).status).toBe(400);
    // planFirstAtStart must be answered
    expect((await startRun(bartek.token, { longFlow: { mode: 'decide_and_report', budget: DEFAULT_FLOW_BUDGET } })).status).toBe(400);
    // unknown keys are refused (strict)
    expect((await startRun(bartek.token, { longFlow: longFlow({ autoApprovePlan: true }) })).status).toBe(400);
    expect(await runCount()).toBe(before);
  });

  it('"Plan first at the start" makes the run plan first (one human stop at the start)', async () => {
    const res = await startRun(bartek.token, { prompt: 'plan the long refactor', longFlow: longFlow({ planFirstAtStart: true }) });
    expect(res.status).toBe(201);
    const [row] = await t.db<{ planPhase: string | null }[]>`SELECT plan_phase FROM agent_runs WHERE id = ${res.body.run.id}`;
    expect(row!.planPhase).toBe('planning');
    expect((await longFlowRow(res.body.run.id))!.planFirstAtStart).toBe(true);
    await api('POST', `/api/agents/runs/${res.body.run.id}/cancel`, bartek.token);
  });

  it("server side: a member cannot switch it on for someone else's run, an admin can; an agent never", async () => {
    const settings = longFlow();
    // bartek (member) asks for it on a run paid by cezary
    await expect(agents().runAgent(agentId, { prompt: 'x', actingUserId: cezary.user.id, longFlow: { settings, enabledBy: bartek.user.id, via: 'app' } })).rejects.toMatchObject({ status: 403 });
    // ala (admin) may
    const h = await agents().runAgent(agentId, { prompt: 'x', actingUserId: cezary.user.id, longFlow: { settings, enabledBy: ala.user.id, via: 'app' } });
    expect(await longFlowRow(h.runId)).toMatchObject({ enabledBy: ala.user.id });
    await h.done;
    // an agent (tool / agent-started run) never
    await expect(agents().runAgent(agentId, { prompt: 'x', actingUserId: cezary.user.id, longFlow: { settings, enabledBy: cezary.user.id, via: 'agent' } })).rejects.toMatchObject({ status: 403 });
    // a user outside the org
    const stranger = crypto.randomUUID();
    await expect(agents().runAgent(agentId, { prompt: 'x', actingUserId: cezary.user.id, longFlow: { settings, enabledBy: stranger, via: 'app' } })).rejects.toMatchObject({ status: 403 });
  });

  it('a long-flow claim in the run context is ignored (only a checked request counts)', async () => {
    const h = await agents().runAgent(agentId, { prompt: 'x', actingUserId: bartek.user.id, context: { longFlow: longFlow(), decisionMode: 'decide_and_report' } });
    expect(await longFlowRow(h.runId)).toBeNull();
    const [row] = await t.db<{ context: Record<string, unknown> }[]>`SELECT context FROM agent_runs WHERE id = ${h.runId}`;
    expect(row!.context['longFlow']).toBeUndefined();
    expect(row!.context['decisionMode']).toBeUndefined();
    await h.done;
  });

  it('a run joins a given flow (workflow run id)', async () => {
    const flowId = crypto.randomUUID();
    const h = await agents().runAgent(agentId, { prompt: 'x', actingUserId: bartek.user.id, longFlow: { settings: longFlow(), enabledBy: bartek.user.id, via: 'app', flowId } });
    expect((await longFlowRow(h.runId))!.flowId).toBe(flowId);
    await h.done;
  });
});

describe('agent decisions', () => {
  it('are recorded only for decide-and-report runs, bounded and consistent, and listed per run and per flow', async () => {
    const ask = await agents().runAgent(agentId, { prompt: 'x', actingUserId: bartek.user.id });
    await expect(agents().recordDecision({ runId: ask.runId, decision: decision() })).rejects.toMatchObject({ status: 409, code: 'not_decide_and_report' });
    await ask.done;

    const res = await startRun(bartek.token, { longFlow: longFlow() });
    const runId = res.body.run.id;
    const d = await agents().recordDecision({ runId, decision: decision() });
    expect(agentDecisionSchema.parse(d)).toBeTruthy();
    expect(d).toMatchObject({
      runId,
      flowId: runId,
      agentId,
      principalId: bartek.user.id,
      payerId: bartek.user.id,
      status: 'decided',
      chosenKey: 'A',
      impact: 'reversible',
      checkpoint: { turn: 3 },
      change: null,
    });
    expect(recorded.map((e) => e.decision.id)).toEqual([d.id]);

    // irreversible choices wait for a person instead
    await expect(agents().recordDecision({ runId, decision: decision({ impact: 'irreversible' }) })).rejects.toMatchObject({ status: 400, code: 'irreversible_decision' });
    // the agent picks the option it recommended
    await expect(agents().recordDecision({ runId, decision: decision({ chosenKey: 'B' }) })).rejects.toMatchObject({ status: 400 });
    // a reason is required and bounded
    await expect(agents().recordDecision({ runId, decision: decision({ reason: '' }) })).rejects.toMatchObject({ status: 400 });
    await expect(agents().recordDecision({ runId, decision: decision({ reason: 'x'.repeat(2001) }) })).rejects.toMatchObject({ status: 400 });
    // a checkpoint ref must be a decision ref
    await expect(agents().recordDecision({ runId, decision: decision({ checkpoint: { worktreeRef: 'refs/heads/main' } }) })).rejects.toMatchObject({ status: 400 });

    // a newer decision supersedes the old one
    const d2 = await agents().recordDecision({ runId, decision: decision({ supersedes: d.id, checkpoint: { worktreeRef: `refs/hive/decisions/${d.id}` } }) });
    const list = await agents().listDecisions({ runId });
    expect(list.map((x) => [x.id, x.status])).toEqual([
      [d.id, 'superseded'],
      [d2.id, 'decided'],
    ]);
    expect(changed.map((e) => [e.decision.id, e.decision.status, e.previousStatus])).toEqual([[d.id, 'superseded', 'decided']]);
    expect((await agents().listDecisions({ orgId, flowId: runId })).length).toBe(2);
    expect((await agents().listDecisions({ orgId: crypto.randomUUID(), flowId: runId })).length).toBe(0);

    // readers of the run see them; others don't (same visibility as the run)
    const mine = await api<RunDecisionsResponse>('GET', `/api/agents/runs/${runId}/decisions`, bartek.token);
    expect(mine.body.decisions.map((x) => x.id)).toEqual([d.id, d2.id]);
    expect((await api('GET', `/api/agents/runs/${runId}/decisions`, cezary.token)).status).toBe(404);
    await api('POST', `/api/agents/runs/${runId}/cancel`, bartek.token);
  });
});
