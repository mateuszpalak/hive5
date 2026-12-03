import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FLOW_BUDGET,
  type AgentsService,
  type ChatService,
  type Id,
  type TasksService,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeTasks } from './test-fakes.ts';
import type { WorkflowRunView } from './types.ts';

/**
 * PLQ-561 (D57) part 5: the advisory decision node and "Decide and report" per workflow.
 * Real Postgres, fake agents (no provider, no network).
 */

let t: TestApp;
let ala: { token: string; id: Id }; // org owner (admin)
let bob: { token: string; id: Id }; // member
let orgId: Id;
const agents = new FakeAgents();
const events: { type: string; payload: unknown }[] = [];
/** what the `chooser` agent answers at a decision point */
let pick: { choice: string; reason?: string; impact?: string } | null = { choice: 'B', reason: 'B is safer', impact: 'reversible' };

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}, label = id): WorkflowNode => ({ id, kind, label, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string, label?: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target, ...(label ? { label } : {}) });

const SETTINGS = { mode: 'decide_and_report', budget: DEFAULT_FLOW_BUDGET, toolApprovalPolicy: 'wait', planFirstAtStart: true, resumeAfterReset: false } as const;

/** start → work (chooser) → pick (decision) → A: after → end, B: other → end2 */
function pickGraph(decision: WorkflowNode['config'] = { question: 'Which way?' }): WorkflowGraph {
  return {
    nodes: [
      n('start', 'start'),
      n('work', 'agent', { agentSlug: 'chooser', instruction: 'Do the work' }),
      n('pick', 'decision', decision, 'Pick a way'),
      n('after', 'agent', { agentSlug: 'writer', instruction: 'Path A' }, 'Path A step'),
      n('other', 'agent', { agentSlug: 'writer', instruction: 'Path B' }, 'Path B step'),
      n('end', 'end'),
      n('end2', 'end'),
    ],
    edges: [e('start', 'work'), e('work', 'pick'), e('pick', 'after', 'Keep it simple'), e('pick', 'other'), e('after', 'end'), e('other', 'end2')],
  };
}

async function api<T = unknown>(method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

async function createWorkflow(graph: WorkflowGraph, token = ala.token): Promise<Id> {
  const res = await api<{ workflow: { id: Id } }>('POST', '/api/workflows', token, { name: `WF ${crypto.randomUUID().slice(0, 6)}`, graph });
  expect(res.status).toBe(201);
  return res.body.workflow.id;
}

const setDefault = (id: Id, token: string, longFlow: unknown = SETTINGS) =>
  api<{ workflow: { longFlow: unknown }; error?: { key?: string } }>('PUT', `/api/workflows/${id}/long-flow`, token, { longFlow });
const startRun = (id: Id, token: string, body: Record<string, unknown> = {}) => api<{ run: WorkflowRunView; error?: { key?: string } }>('POST', `/api/workflows/${id}/runs`, token, body);

async function getRun(runId: Id): Promise<WorkflowRunView> {
  return (await t.services.workflows.getRun(runId)) as WorkflowRunView;
}

async function waitFor(runId: Id, pred: (r: WorkflowRunView) => boolean, timeoutMs = 5000): Promise<WorkflowRunView> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await workflowsInternals.get(t.services)!.engine.idle();
    const run = await getRun(runId);
    if (pred(run)) return run;
    if (Date.now() > deadline) throw new Error(`timeout; run status ${run.status}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const settled = (r: WorkflowRunView) => ['succeeded', 'failed', 'cancelled', 'blocked'].includes(r.status);
const step = (run: WorkflowRunView, nodeId: string) => run.steps.filter((s) => s.nodeId === nodeId).sort((a, b) => b.attempt - a.attempt)[0]!;
const callsOf = (runId: Id) => agents.calls.filter((c) => c.options.context?.workflowRunId === runId);

const runners = new FakeRunners();

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  t.services.provide('tasks', new FakeTasks(t.bus) as unknown as TasksService);
  t.bus.onAny((type, payload) => {
    events.push({ type, payload });
  });
  const a = await t.login('ala@example.com', 'Ala');
  ala = { token: a.token, id: a.user.id };
  const b = await t.login('bob@example.com', 'Bob');
  bob = { token: b.token, id: b.user.id };
  orgId = (await api<{ orgs: { id: Id }[] }>('GET', '/api/orgs', ala.token)).body.orgs[0]!.id;
  // PLQ-574 (D60): automatic starts run on the author's sandboxed device
  runners.add(ala.id, orgId);
  runners.add(bob.id, orgId);
  t.services.provide('runners', runners.service());
  agents.add(agentFixture(orgId, 'chooser', 'Chooser'), (opts) =>
    opts.prompt.includes('decision point') && pick ? { result: `I looked at it.\n\n\`\`\`json\n${JSON.stringify(pick)}\n\`\`\`` } : { result: 'Work done' },
  );
  agents.add(agentFixture(orgId, 'writer', 'Writer'), () => ({ result: 'Written' }));
});

afterAll(() => t.close());

beforeEach(() => {
  events.length = 0;
  pick = { choice: 'B', reason: 'B is safer', impact: 'reversible' };
});

describe('decision point in ask mode (the default)', () => {
  it('the previous agent recommends, the run waits for a person, who chooses an option; that edge is taken', async () => {
    const id = await createWorkflow(pickGraph());
    const started = await startRun(id, ala.token);
    expect(started.status).toBe(201);
    expect(started.body.run.longFlow).toBeNull();
    const run = await waitFor(started.body.run.id, settled);
    expect(run.status).toBe('blocked');
    const waiting = step(run, 'pick');
    expect(waiting.status).toBe('blocked');
    expect(waiting.output).toMatchObject({
      question: 'Which way?',
      mode: 'ask',
      waiting: true,
      options: [
        { key: 'A', label: 'Keep it simple', edgeId: 'pick->after' },
        // an unlabelled option takes the next step's name
        { key: 'B', label: 'Path B step', edgeId: 'pick->other' },
      ],
      recommendation: { key: 'B', reason: 'B is safer', impact: 'reversible' },
      agentName: 'Chooser',
    });
    // the agent of the step before recommends, in ask mode (no long flow), and is told a person decides
    const deciderCall = callsOf(run.id).find((c) => c.options.context?.workflowNodeId === 'pick')!;
    expect(deciderCall.options.longFlow).toBeUndefined();
    expect(deciderCall.options.prompt).toContain('A person makes the choice');
    expect(agents.decisions.filter((d) => d.flowId === run.id)).toEqual([]);
    // the run principal and admins are notified (waiting for a person)
    const notes = events.filter((x) => x.type === 'notification').map((x) => (x.payload as { notification: { title: string; link: string } }).notification);
    expect(notes.some((m) => m.title.includes('Pick a way') && m.link === `/workflows/runs/${run.id}`)).toBe(true);

    // a member who is not the run principal cannot choose; an API token cannot either
    const byBob = await api<{ error: { key: string } }>('POST', `/api/workflows/runs/${run.id}/steps/pick/choose`, bob.token, { key: 'A' });
    expect(byBob.status).toBe(403);
    expect(byBob.body.error.key).toBe('decisionChosenByStarterOrAdmin');
    const token = (await t.auth.createApiToken(ala.id, 'script')).token;
    const byToken = await api<{ error: { key: string } }>('POST', `/api/workflows/runs/${run.id}/steps/pick/choose`, token, { key: 'A' });
    expect(byToken.status).toBe(403);
    expect(byToken.body.error.key).toBe('decisionChosenInApp');
    // only an existing option
    expect((await api('POST', `/api/workflows/runs/${run.id}/steps/pick/choose`, ala.token, { key: 'C' })).status).toBe(400);

    // the person picks A, not the recommendation: the A edge is taken, B is skipped
    const chosen = await api('POST', `/api/workflows/runs/${run.id}/steps/pick/choose`, ala.token, { key: 'A', comment: 'Simple is enough' });
    expect(chosen.status).toBe(200);
    const done = await waitFor(run.id, settled);
    expect(done.status).toBe('succeeded');
    expect(step(done, 'pick').output).toMatchObject({ choice: 'A', choiceLabel: 'Keep it simple', edgeId: 'pick->after', decidedBy: 'person', decidedById: ala.id, comment: 'Simple is enough' });
    expect(step(done, 'after').status).toBe('succeeded');
    expect(step(done, 'other').status).toBe('skipped');
    expect(done.edgeStates).toMatchObject({ 'pick->after': 'taken', 'pick->other': 'skipped' });
    // a second choice is refused: the point no longer waits
    expect((await api('POST', `/api/workflows/runs/${run.id}/steps/pick/choose`, ala.token, { key: 'B' })).status).toBe(409);
  });

  it('without any agent to recommend, the point waits for a person right away', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('pick', 'decision', { question: 'Go?' }), n('a', 'end'), n('b', 'end')],
      edges: [e('start', 'pick'), e('pick', 'a', 'Yes'), e('pick', 'b', 'No')],
    });
    const run = await waitFor((await startRun(id, ala.token)).body.run.id, settled);
    expect(step(run, 'pick').status).toBe('blocked');
    expect(step(run, 'pick').output).not.toHaveProperty('recommendation');
    expect(step(run, 'pick').log).toContain('No agent recommends an option');
  });

  it('a decision point needs 2 to 6 outgoing edges (validation error, no run)', async () => {
    const id = await createWorkflow({ nodes: [n('start', 'start'), n('pick', 'decision', { question: 'Go?' }), n('a', 'end')], edges: [e('start', 'pick'), e('pick', 'a', 'Yes')] });
    const res = await startRun(id, ala.token);
    expect(res.status).toBe(400);
  });
});

describe('decision point in "Decide and report" mode', () => {
  it('takes the recommendation, records an agent decision for the workflow node and continues on that edge', async () => {
    const id = await createWorkflow(pickGraph());
    expect((await setDefault(id, ala.token)).status).toBe(200);
    const started = await startRun(id, ala.token);
    expect(started.body.run.longFlow).toEqual({ settings: SETTINGS, enabledBy: ala.id, via: 'app', source: 'workflow_default' });
    const run = await waitFor(started.body.run.id, settled);
    expect(run.status).toBe('succeeded');
    expect(step(run, 'pick').output).toMatchObject({ mode: 'decide_and_report', choice: 'B', edgeId: 'pick->other', decidedBy: 'agent', reason: 'B is safer' });
    expect(step(run, 'other').status).toBe('succeeded');
    expect(step(run, 'after').status).toBe('skipped');
    // recorded through the part 1 path: on the deciding agent run, flow = the workflow run
    const recorded = agents.decisions.filter((d) => d.flowId === run.id);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.decision).toMatchObject({
      source: 'workflow_node',
      workflowNodeId: 'pick',
      question: 'Which way?',
      chosenKey: 'B',
      reason: 'B is safer',
      impact: 'reversible',
      checkpoint: { stepAttempt: 1 },
      options: [
        { key: 'A', label: 'Keep it simple' },
        { key: 'B', label: 'Path B step', recommended: true },
      ],
    });
    expect(step(run, 'pick').output?.['agentDecisionId']).toBe(recorded[0]!.id);
    // every agent run of the flow gets the mode with flowId = the workflow run and the right enabledBy / via;
    // "plan first" is one stop at the start: only the first agent run plans
    const calls = callsOf(run.id);
    for (const c of calls) expect(c.options.longFlow).toMatchObject({ enabledBy: ala.id, via: 'app', flowId: run.id, settings: { mode: 'decide_and_report', budget: DEFAULT_FLOW_BUDGET } });
    const plan = Object.fromEntries(calls.map((c) => [c.options.context?.workflowNodeId, (c.options.longFlow?.settings as { planFirstAtStart: boolean }).planFirstAtStart]));
    expect(plan).toEqual({ work: true, pick: false, other: false });
  });

  it('an irreversible choice, or an answer without a valid option, waits for a person', async () => {
    const id = await createWorkflow(pickGraph({ question: 'Delete the old data?', agentSlug: 'chooser' }));
    await setDefault(id, ala.token);
    pick = { choice: 'A', reason: 'Clean up', impact: 'irreversible' };
    const run = await waitFor((await startRun(id, ala.token)).body.run.id, settled);
    expect(step(run, 'pick').status).toBe('blocked');
    expect(step(run, 'pick').output).toMatchObject({ waiting: true, recommendation: { key: 'A', impact: 'irreversible' } });
    expect(agents.decisions.filter((d) => d.flowId === run.id)).toEqual([]);

    pick = { choice: 'Z', reason: 'no such option' };
    const run2 = await waitFor((await startRun(id, ala.token)).body.run.id, settled);
    expect(step(run2, 'pick').status).toBe('blocked');
    expect(step(run2, 'pick').log).toContain('did not name one of the options');
    // a person still decides
    expect((await api('POST', `/api/workflows/runs/${run2.id}/steps/pick/choose`, ala.token, { key: 'B' })).status).toBe(200);
    expect((await waitFor(run2.id, settled)).status).toBe('succeeded');
  });
});

describe('flow budget (PLQ-561 PR 7)', () => {
  it('each agent step asks the budget first; a reached limit parks the run until the payer continues or ends it', async () => {
    const id = await createWorkflow(pickGraph());
    await setDefault(id, ala.token);
    agents.budgetAllowed = false;
    const started = await startRun(id, ala.token);
    const parked = await waitFor(started.body.run.id, settled);
    expect(parked.status).toBe('blocked');
    expect(step(parked, 'work').status).toBe('blocked');
    expect(step(parked, 'work').output).toMatchObject({ flowBudgetParked: true, flowId: parked.id });
    expect(step(parked, 'work').log).toContain('budget');
    expect(callsOf(parked.id)).toEqual([]);
    expect(agents.budgetChecks.at(-1)).toMatchObject({ orgId, flowId: parked.id, workflowRunId: parked.id, payerId: ala.id, budget: DEFAULT_FLOW_BUDGET, startingRuns: 1, providers: ['fake'] });

    // "Continue (+N)": the parked step starts again (checking the raised budget first)
    agents.budgetAllowed = true;
    await t.bus.emit('agent.flow_budget.decided', { flowId: parked.id, orgId, workflowRunId: parked.id, action: 'continue', decidedBy: ala.id });
    const done = await waitFor(parked.id, (r) => r.status === 'succeeded' || r.status === 'failed');
    expect(done.status).toBe('succeeded');
    expect(step(done, 'work').attempt).toBe(2);

    // "End": the run is cancelled
    agents.budgetAllowed = false;
    const second = await waitFor((await startRun(id, ala.token)).body.run.id, settled);
    expect(second.status).toBe('blocked');
    await t.bus.emit('agent.flow_budget.decided', { flowId: second.id, orgId, workflowRunId: second.id, action: 'end', decidedBy: ala.id });
    expect((await waitFor(second.id, (r) => r.status === 'cancelled')).status).toBe('cancelled');
    agents.budgetAllowed = true;
  });

  it('a run that asks never checks the budget', async () => {
    const before = agents.budgetChecks.length;
    const id = await createWorkflow(pickGraph());
    const run = await waitFor((await startRun(id, ala.token)).body.run.id, settled);
    expect(run.longFlow).toBeNull();
    expect(agents.budgetChecks.length).toBe(before);
  });
});

describe('who switches the mode on (D57)', () => {
  it('the workflow default: only the author or an admin, switched on only in the app; ask clears it', async () => {
    const id = await createWorkflow(pickGraph());
    const byMember = await setDefault(id, bob.token);
    expect(byMember.status).toBe(403);
    expect(byMember.body.error?.key).toBe('workflowLongFlowAuthorOrAdmin');
    const token = (await t.auth.createApiToken(ala.id, 'script')).token;
    const byToken = await setDefault(id, token);
    expect(byToken.status).toBe(403);
    expect(byToken.body.error?.key).toBe('decideAndReportApiToken');
    // a budget is part of switching it on
    expect((await setDefault(id, ala.token, { mode: 'decide_and_report', toolApprovalPolicy: 'wait', planFirstAtStart: false })).status).toBe(400);
    const on = await setDefault(id, ala.token);
    expect(on.body.workflow.longFlow).toMatchObject({ settings: SETTINGS, setBy: ala.id });
    const off = await setDefault(id, token, { mode: 'ask' });
    expect(off.status).toBe(200);
    expect(off.body.workflow.longFlow).toBeNull();
  });

  it('a start by hand: the default applies in the app, may be switched off; a token never switches it on', async () => {
    const id = await createWorkflow(pickGraph());
    await setDefault(id, ala.token);
    // another member starts it in the app: they pay, so it is on for them
    const byBob = await startRun(id, bob.token);
    expect(byBob.body.run.longFlow).toMatchObject({ enabledBy: bob.id, via: 'app', source: 'workflow_default' });
    await waitFor(byBob.body.run.id, settled);
    // switched off for one run
    const off = await startRun(id, bob.token, { longFlow: { mode: 'ask' } });
    expect(off.body.run.longFlow).toBeNull();
    const offRun = await waitFor(off.body.run.id, settled);
    expect(step(offRun, 'start').log).toContain('switched "Decide and report" off for this run');
    expect(callsOf(offRun.id).every((c) => c.options.longFlow === undefined)).toBe(true);
    // a personal API token: the default does not apply, and asking for it is refused
    const token = (await t.auth.createApiToken(bob.id, 'script')).token;
    const viaToken = await startRun(id, token);
    expect(viaToken.status).toBe(201);
    expect(viaToken.body.run.longFlow).toBeNull();
    await waitFor(viaToken.body.run.id, settled);
    const askedViaToken = await startRun(id, token, { longFlow: SETTINGS });
    expect(askedViaToken.status).toBe(403);
    expect(askedViaToken.body.error?.key).toBe('decideAndReportApiToken');
    // without a default, the person may switch it on for their own run (they pay)
    const plain = await createWorkflow(pickGraph(), bob.token);
    const own = await startRun(plain, bob.token, { longFlow: SETTINGS });
    expect(own.body.run.longFlow).toMatchObject({ enabledBy: bob.id, source: 'start' });
    await waitFor(own.body.run.id, settled);
  });

  it('event / schedule / webhook starts use the default only when the author set it (the author pays); agent starts never', async () => {
    const byAuthor = await createWorkflow(pickGraph(), bob.token);
    expect((await setDefault(byAuthor, bob.token)).status).toBe(200);
    const scheduled = await t.services.workflows.startRun({ workflowId: byAuthor, orgId, startedBy: { kind: 'system' }, provenance: { kind: 'schedule', sourceId: 'cron', onBehalfOfOwner: false } });
    expect(scheduled.longFlow).toEqual({ settings: SETTINGS, enabledBy: bob.id, via: 'app', source: 'workflow_default' });
    const done = await waitFor(scheduled.id, settled);
    // still no owner authority (D5): the steps run with onBehalfOfOwner false
    const call = callsOf(done.id).find((c) => c.options.context?.workflowNodeId === 'work')!;
    expect(call.options.actingUserId).toBe(bob.id);
    expect(call.options.context?.provenance).toMatchObject({ onBehalfOfOwner: false });
    expect(call.options.longFlow).toMatchObject({ enabledBy: bob.id, flowId: done.id });
    // a caller's request does not matter for an unattended start
    const ignored = await t.services.workflows.startRun({ workflowId: byAuthor, orgId, startedBy: { kind: 'system' }, longFlow: { via: 'app', settings: { mode: 'ask' } } });
    expect(ignored.longFlow).toMatchObject({ source: 'workflow_default' });
    await waitFor(ignored.id, settled);

    // the admin set it on someone else's workflow: an automatic start asks
    const notByAuthor = await createWorkflow(pickGraph(), bob.token);
    expect((await setDefault(notByAuthor, ala.token)).status).toBe(200);
    const webhook = await t.services.workflows.startRun({ workflowId: notByAuthor, orgId, startedBy: { kind: 'system' }, provenance: { kind: 'webhook', sourceId: 'gh', onBehalfOfOwner: false } });
    expect(webhook.longFlow).toBeNull();
    const webhookRun = await waitFor(webhook.id, settled);
    expect(step(webhookRun, 'start').log).toContain('its author did not set it');

    // started by an agent: never
    const byAgent = await t.services.workflows.startRun({ workflowId: byAuthor, orgId, startedBy: { kind: 'agent', id: agents.agents[0]!.id }, context: { actingUserId: bob.id } });
    expect(byAgent.longFlow).toBeNull();
    await waitFor(byAgent.id, settled);
  });
});

describe('gate protection (approvalChanges)', () => {
  it('turning a gate into a decision point counts as removing the gate: 403 for a non-admin, allowed for an admin', async () => {
    const gated: WorkflowGraph = {
      nodes: [n('start', 'start'), n('gate', 'approval', { approvers: 'starter', criteria: 'Looks good' }, 'Ship?'), n('a', 'end'), n('b', 'end')],
      edges: [e('start', 'gate'), { id: 'g1', source: 'gate', target: 'a', condition: 'approve' }, { id: 'g2', source: 'gate', target: 'b', condition: 'reject' }],
    };
    const softened: WorkflowGraph = {
      nodes: gated.nodes.map((x) => (x.id === 'gate' ? { ...x, kind: 'decision', config: { question: 'Ship?' } } : x)),
      edges: [e('start', 'gate'), { id: 'g1', source: 'gate', target: 'a', label: 'Ship' }, { id: 'g2', source: 'gate', target: 'b', label: 'Hold' }],
    };
    const id = await createWorkflow(gated, bob.token);
    const byAuthor = await api<{ error: { key: string; message: string } }>('PUT', `/api/workflows/${id}`, bob.token, { graph: softened });
    expect(byAuthor.status).toBe(403);
    expect(byAuthor.body.error.key).toBe('changingApproversCriteriaApprovalGateNeeds');
    expect(byAuthor.body.error.message).toContain('"Ship?" (removed)');
    // adding a decision point elsewhere is fine for the author
    const added: WorkflowGraph = {
      nodes: [...gated.nodes, n('pick', 'decision', { question: 'Which?' }), n('c', 'end')],
      edges: [...gated.edges.filter((x) => x.id !== 'g1'), { id: 'g1', source: 'gate', target: 'pick', condition: 'approve' }, e('pick', 'a', 'A'), e('pick', 'c', 'C')],
    };
    // (re-routing the approve path is a gate change too, so keep the gate's edges and hang the point after "a")
    const addedAfter: WorkflowGraph = {
      nodes: [...gated.nodes.filter((x) => x.id !== 'a'), n('a', 'agent', { agentSlug: 'writer' }), n('pick', 'decision', { question: 'Which?' }), n('c', 'end'), n('d', 'end')],
      edges: [...gated.edges, e('a', 'pick'), e('pick', 'c', 'C'), e('pick', 'd', 'D')],
    };
    expect((await api('PUT', `/api/workflows/${id}`, bob.token, { graph: added })).status).toBe(403);
    expect((await api('PUT', `/api/workflows/${id}`, bob.token, { graph: addedAfter })).status).toBe(200);
    // an admin may turn the gate into a decision point
    expect((await api('PUT', `/api/workflows/${id}`, ala.token, { graph: softened })).status).toBe(200);
  });
});
