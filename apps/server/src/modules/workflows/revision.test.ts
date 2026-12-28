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
import { HttpError } from '../../sdk.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeTasks } from './test-fakes.ts';
import type { WorkflowRunView } from './types.ts';

let t: TestApp;
let ala: { token: string; id: Id };
let bob: { token: string; id: Id };
let orgId: Id;
const agents = new FakeAgents();
const chat = new FakeChat();
let tasks: FakeTasks;
const pick = { choice: 'B', reason: 'B is safer', impact: 'reversible' };
let hangWriter = false;

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}, label = id): WorkflowNode => ({ id, kind, label, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string, label?: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target, ...(label ? { label } : {}) });

const SETTINGS = { mode: 'decide_and_report', budget: DEFAULT_FLOW_BUDGET, toolApprovalPolicy: 'wait', planFirstAtStart: true, resumeAfterReset: false } as const;

async function api<T = unknown>(method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

async function decideAndReportWorkflow(graph: WorkflowGraph): Promise<Id> {
  const res = await api<{ workflow: { id: Id } }>('POST', '/api/workflows', ala.token, { name: `WF ${crypto.randomUUID().slice(0, 6)}`, graph });
  expect(res.status).toBe(201);
  expect((await api('PUT', `/api/workflows/${res.body.workflow.id}/long-flow`, ala.token, { longFlow: SETTINGS })).status).toBe(200);
  return res.body.workflow.id;
}

const startRun = async (id: Id) => (await api<{ run: WorkflowRunView }>('POST', `/api/workflows/${id}/runs`, ala.token, {})).body.run;
const getRun = async (runId: Id) => (await t.services.workflows.getRun(runId)) as WorkflowRunView;
const engine = () => workflowsInternals.get(t.services)!.engine;

async function waitFor(runId: Id, pred: (r: WorkflowRunView) => boolean, timeoutMs = 5000): Promise<WorkflowRunView> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await engine().idle();
    const run = await getRun(runId);
    if (pred(run)) return run;
    if (Date.now() > deadline) throw new Error(`timeout; run status ${run.status}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const settled = (r: WorkflowRunView) => ['succeeded', 'failed', 'cancelled', 'blocked'].includes(r.status);
const step = (run: WorkflowRunView, nodeId: string) =>
  run.steps.filter((s) => s.nodeId === nodeId).sort((a, b) => b.attempt - a.attempt)[0]! as WorkflowRunView['steps'][number] & { meta: Record<string, unknown> };
const callsOf = (runId: Id) => agents.calls.filter((c) => c.options.context?.workflowRunId === runId);

function revise(runId: Id, input: { key: string; requestId?: string; stopRunning?: boolean; nodeId?: string; via?: 'app' | 'api' }) {
  return t.services.workflows.startRevision!({
    runId,
    nodeId: input.nodeId ?? 'pick',
    key: input.key,
    actingUserId: bob.id,
    via: input.via ?? 'app',
    requestId: input.requestId ?? crypto.randomUUID(),
    decisionId: null,
    comment: 'Try the simple path',
    ...(input.stopRunning !== undefined ? { stopRunning: input.stopRunning } : {}),
  });
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chatAgents', agents as unknown as AgentsService);
  t.services.provide('chat', chat as unknown as ChatService);
  tasks = new FakeTasks(t.bus);
  t.services.provide('tasks', tasks as unknown as TasksService);
  t.services.provide('chatTasks', new FakeTasks(t.bus) as unknown as TasksService);
  t.services.provide('agentTasks', new FakeTasks(t.bus) as unknown as TasksService);
  const a = await t.login('ala@example.com', 'Ala');
  ala = { token: a.token, id: a.user.id };
  const b = await t.login('bob@example.com', 'Bob');
  bob = { token: b.token, id: b.user.id };
  orgId = (await api<{ orgs: { id: Id }[] }>('GET', '/api/orgs', ala.token)).body.orgs[0]!.id;
  agents.add(agentFixture(orgId, 'chooser', 'Chooser'), (opts) =>
    opts.prompt.includes('decision point') ? { result: `Looked at it.\n\n\`\`\`json\n${JSON.stringify(pick)}\n\`\`\`` } : { result: 'Plan: do the work' },
  );
  agents.add(agentFixture(orgId, 'writer', 'Writer'), () => (hangWriter ? { hang: true } : { result: 'Written' }));
});

afterAll(() => t.close());

beforeEach(() => {
  hangWriter = false;
  agents.budgetAllowed = true;
});

const pickGraph = (): WorkflowGraph => ({
  nodes: [
    n('start', 'start'),
    n('work', 'agent', { agentSlug: 'chooser', instruction: 'Do the work', artifact: { name: 'plan' } }),
    n('pick', 'decision', { question: 'Which way?' }, 'Pick a way'),
    n('after', 'agent', { agentSlug: 'writer', instruction: 'Path A' }, 'Path A step'),
    n('other', 'agent', { agentSlug: 'writer', instruction: 'Path B' }, 'Path B step'),
    n('end', 'end'),
    n('end2', 'end'),
  ],
  edges: [e('start', 'work'), e('work', 'pick'), e('pick', 'after', 'Keep it simple'), e('pick', 'other', 'Be careful'), e('after', 'end'), e('other', 'end2')],
});

describe('revision run from a decision point', () => {
  it('copies the steps before the node, takes the changed option and continues along its edge', async () => {
    const original = await waitFor((await startRun(await decideAndReportWorkflow(pickGraph()))).id, settled);
    expect(original.status).toBe('succeeded');
    expect(step(original, 'pick').output).toMatchObject({ choice: 'B', decidedBy: 'agent' });
    const originalArtifacts = (await api<{ artifacts: { name: string; docId: Id | null; body: string | null }[] }>('GET', `/api/workflows/runs/${original.id}`, ala.token)).body.artifacts;
    expect(originalArtifacts.map((a) => a.name)).toEqual(['plan']);
    const workCalls = agents.callsFor('chooser').length;

    const requestId = crypto.randomUUID();
    const res = await revise(original.id, { key: 'A', requestId });
    expect(res.replayed).toBe(false);
    expect(res.stoppedRunIds).toEqual([]);
    const revision = await waitFor(res.run.id, settled);
    expect(revision.status).toBe('succeeded');
    expect(revision.startedBy).toEqual({ kind: 'user', id: bob.id });
    expect(revision.revisionOf).toEqual({ runId: original.id, nodeId: 'pick', key: 'A', previousKey: 'B', decisionId: null, requestedBy: bob.id, comment: 'Try the simple path' });
    expect(revision.flowId).toBe(original.id);
    expect((await getRun(original.id)).revisions).toEqual([{ id: revision.id, nodeId: 'pick', status: 'succeeded', startedAt: revision.startedAt }]);
    expect((await getRun(original.id)).status).toBe('succeeded');

    for (const nodeId of ['start', 'work']) {
      expect(step(revision, nodeId).status).toBe('succeeded');
      expect(step(revision, nodeId).meta).toMatchObject({ copiedFrom: { runId: original.id, stepId: step(original, nodeId).id } });
      expect(step(revision, nodeId).output).toEqual(step(original, nodeId).output);
    }
    expect(agents.callsFor('chooser').length).toBe(workCalls);
    const revArtifacts = (await api<{ artifacts: { name: string; docId: Id | null; body: string | null; runId: Id }[] }>('GET', `/api/workflows/runs/${revision.id}`, bob.token)).body.artifacts;
    expect(revArtifacts.map((a) => ({ name: a.name, docId: a.docId, body: a.body }))).toEqual(originalArtifacts.map((a) => ({ name: a.name, docId: a.docId, body: a.body })));

    expect(step(revision, 'pick').output).toMatchObject({ choice: 'A', edgeId: 'pick->after', decidedBy: 'person', decidedById: bob.id, previousChoice: 'B', revisionOf: original.id });
    expect(step(revision, 'after').status).toBe('succeeded');
    expect(step(revision, 'other').status).toBe('skipped');
    expect(revision.edgeStates).toMatchObject({ 'start->work': 'taken', 'work->pick': 'taken', 'pick->after': 'taken', 'pick->other': 'skipped' });

    const [afterCall] = callsOf(revision.id);
    expect(afterCall!.options.actingUserId).toBe(bob.id);
    expect(afterCall!.options.idempotencyKey).toBe(`${revision.id}:after:1`);
    expect(afterCall!.options.longFlow).toMatchObject({ enabledBy: bob.id, via: 'app', flowId: original.id, settings: { planFirstAtStart: false } });
    expect(agents.budgetChecks.filter((c) => c.workflowRunId === revision.id).map((c) => c.flowId)).toEqual([original.id]);

    const again = await revise(original.id, { key: 'A', requestId });
    expect(again.replayed).toBe(true);
    expect(again.run.id).toBe(revision.id);
    expect((await getRun(original.id)).revisions).toHaveLength(1);
  });

  it('refuses an API client, the same option, an unknown option and a node that is not a decision point', async () => {
    const original = await waitFor((await startRun(await decideAndReportWorkflow(pickGraph()))).id, settled);
    const status = async (p: Promise<unknown>) =>
      p.then(
        () => 200,
        (err: unknown) => (err instanceof HttpError ? err.status : 500),
      );
    expect(await status(revise(original.id, { key: 'A', via: 'api' }))).toBe(403);
    expect(await status(revise(original.id, { key: 'B' }))).toBe(400);
    expect(await status(revise(original.id, { key: 'F' }))).toBe(400);
    expect(await status(revise(original.id, { key: 'A', nodeId: 'work' }))).toBe(400);
    expect((await getRun(original.id)).revisions).toEqual([]);
  });

  it('a running original: 409 without the flag; with it the original is stopped first, never two runs at once', async () => {
    hangWriter = true;
    const original = await waitFor(
      (await startRun(await decideAndReportWorkflow(pickGraph()))).id,
      (r) => step(r, 'other').status === 'running' && typeof step(r, 'other').meta['agentRunId'] === 'string',
    );
    expect(original.status).toBe('running');
    const refused = await revise(original.id, { key: 'A' }).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(HttpError);
    expect((refused as HttpError).status).toBe(409);
    expect((refused as HttpError).code).toBe('workflow_run_running');
    expect((refused as HttpError).details).toEqual({ runIds: [original.id], nodeId: 'pick', nodeLabel: 'Pick a way' });
    expect((await getRun(original.id)).status).toBe('running');
    expect((await getRun(original.id)).revisions).toEqual([]);

    const res = await revise(original.id, { key: 'A', stopRunning: true });
    expect(res.stoppedRunIds).toEqual([original.id]);
    const stopped = await getRun(original.id);
    expect(stopped.status).toBe('cancelled');
    expect(stopped.error).toContain('revision from "Pick a way"');
    expect(agents.cancelled).toContain(step(original, 'other').meta['agentRunId']);
    const revision = await waitFor(res.run.id, (r) => step(r, 'after').status === 'running');

    const again = await revise(original.id, { key: 'A' }).catch((err: unknown) => err);
    expect((again as HttpError).code).toBe('workflow_run_running');
    expect((again as HttpError).details).toMatchObject({ runIds: [revision.id] });
    hangWriter = false;
    const next = await revise(original.id, { key: 'A', stopRunning: true });
    expect(next.stoppedRunIds).toEqual([revision.id]);
    expect((await getRun(revision.id)).status).toBe('cancelled');
    expect((await waitFor(next.run.id, settled)).status).toBe('succeeded');
    expect((await getRun(original.id)).revisions?.map((r) => r.id)).toEqual([revision.id, next.run.id]);
  });

  it('an action that already had its effect waits in needs_review; "Retry" runs it again with the revision key', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        n('start', 'start'),
        n('pick', 'decision', { question: 'Which writer path?', agentSlug: 'chooser' }, 'Pick a path'),
        n('a1', 'agent', { agentSlug: 'writer', instruction: 'A' }),
        n('b1', 'agent', { agentSlug: 'writer', instruction: 'B' }),
        n('send', 'action', { action: 'hive.post_message', params: { channelId: 'chan-1', body: 'Release notes are ready' }, join: 'any' }, 'Post the notes'),
        n('end', 'end'),
      ],
      edges: [e('start', 'pick'), e('pick', 'a1', 'Path A'), e('pick', 'b1', 'Path B'), e('a1', 'send'), e('b1', 'send'), e('send', 'end')],
    };
    const original = await waitFor((await startRun(await decideAndReportWorkflow(graph))).id, settled);
    expect(original.status).toBe('succeeded');
    const sent = () => chat.messages.filter((m) => m.body === 'Release notes are ready');
    expect(sent()).toHaveLength(1);

    const res = await revise(original.id, { key: 'A' });
    const waiting = await waitFor(res.run.id, settled);
    expect(waiting.status).toBe('blocked');
    expect(step(waiting, 'a1').status).toBe('succeeded');
    const review = step(waiting, 'send');
    expect(review.status).toBe('needs_review');
    expect(review.review?.reason).toContain(`already ran the action hive.post_message in run ${original.id.slice(0, 8)}`);
    expect(review.output).toMatchObject({ repeatOf: { runId: original.id, stepId: step(original, 'send').id } });
    expect(sent()).toHaveLength(1);

    await t.services.workflows.reviewStep({ runId: waiting.id, nodeId: 'send', decision: 'retry', actingUserId: bob.id });
    const done = await waitFor(waiting.id, (r) => r.status === 'succeeded' || r.status === 'failed');
    expect(done.status).toBe('succeeded');
    expect(sent()).toHaveLength(2);
    expect(sent()[1]!.metadata).toMatchObject({ workflowRunId: waiting.id, idempotencyKey: `${waiting.id}:send:1` });

    const res2 = await revise(done.id, { key: 'B' });
    const waiting2 = await waitFor(res2.run.id, settled);
    expect(step(waiting2, 'send').status).toBe('needs_review');
    expect(step(waiting2, 'send').output).toMatchObject({ repeatOf: { runId: done.id } });
    await t.services.workflows.reviewStep({ runId: waiting2.id, nodeId: 'send', decision: 'accept', actingUserId: bob.id });
    expect((await waitFor(waiting2.id, (r) => r.status === 'succeeded')).status).toBe('succeeded');
    expect(sent()).toHaveLength(2);
    expect(waiting2.flowId).toBe(original.id);
  });

  it('gates before the node stay decided; gates the revision reaches wait for people again (D7)', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        n('start', 'start'),
        n('gate0', 'approval', { approvers: 'starter', criteria: 'Go' }, 'Start approval'),
        n('pick', 'decision', { question: 'Which way?', agentSlug: 'chooser' }, 'Pick a way'),
        n('gateA', 'approval', { approvers: 'starter', criteria: 'A ok' }, 'A approval'),
        n('other', 'agent', { agentSlug: 'writer', instruction: 'B' }),
        n('end', 'end'),
        n('end2', 'end'),
      ],
      edges: [e('start', 'gate0'), e('gate0', 'pick'), e('pick', 'gateA', 'Path A'), e('pick', 'other', 'Path B'), e('gateA', 'end'), e('other', 'end2')],
    };
    const started = await startRun(await decideAndReportWorkflow(graph));
    await waitFor(started.id, settled);
    await t.services.workflows.approveGate({ runId: started.id, nodeId: 'gate0', decision: 'approve', actingUserId: ala.id });
    const original = await waitFor(started.id, (r) => r.status === 'succeeded' || r.status === 'failed');
    expect(original.status).toBe('succeeded');

    const res = await revise(original.id, { key: 'A' });
    const revision = await waitFor(res.run.id, settled);
    expect(revision.status).toBe('blocked');
    expect(step(revision, 'gate0').status).toBe('succeeded');
    const detail = (await api<{ approvals: { nodeId: string; status: string }[] }>('GET', `/api/workflows/runs/${revision.id}`, bob.token)).body.approvals;
    expect(detail).toEqual(expect.arrayContaining([expect.objectContaining({ nodeId: 'gate0', status: 'approved' }), expect.objectContaining({ nodeId: 'gateA', status: 'pending' })]));
    expect(step(revision, 'gateA').status).toBe('blocked');
    await t.services.workflows.approveGate({ runId: revision.id, nodeId: 'gateA', decision: 'approve', actingUserId: bob.id });
    expect((await waitFor(revision.id, (r) => r.status === 'succeeded')).status).toBe('succeeded');
  });

  it('an open gate of the original is not inherited: the stopped run cancels it, the revision opens its own', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        n('start', 'start'),
        n('pick', 'decision', { question: 'Which way?', agentSlug: 'chooser' }, 'Pick a way'),
        n('after', 'agent', { agentSlug: 'writer', instruction: 'A' }),
        n('gateB', 'approval', { approvers: 'starter', criteria: 'B ok' }, 'B approval'),
        n('end', 'end'),
        n('end2', 'end'),
      ],
      edges: [e('start', 'pick'), e('pick', 'after', 'Path A'), e('pick', 'gateB', 'Path B'), e('after', 'end'), e('gateB', 'end2')],
    };
    const original = await waitFor((await startRun(await decideAndReportWorkflow(graph))).id, settled);
    expect(original.status).toBe('blocked');
    expect(step(original, 'gateB').status).toBe('blocked');
    const first = await revise(original.id, { key: 'A', stopRunning: true });
    expect((await getRun(original.id)).status).toBe('cancelled');
    const origApprovals = (await api<{ approvals: { nodeId: string; status: string }[] }>('GET', `/api/workflows/runs/${original.id}`, ala.token)).body.approvals;
    expect(origApprovals.find((a) => a.nodeId === 'gateB')?.status).toBe('cancelled');
    const rev = await waitFor(first.run.id, settled);
    expect(rev.status).toBe('succeeded');
    expect(step(rev, 'gateB').status).toBe('skipped');
    const second = await waitFor((await revise(rev.id, { key: 'B' })).run.id, settled);
    expect(second.status).toBe('blocked');
    const approvals = (await api<{ approvals: { nodeId: string; status: string; runId: Id }[] }>('GET', `/api/workflows/runs/${second.id}`, bob.token)).body.approvals;
    expect(approvals.filter((a) => a.nodeId === 'gateB').map((a) => a.status)).toEqual(['pending']);
  });
});

describe('the conversation of the task in a revision (D197)', () => {
  const SECRET = '**Ala**: the merger closes on Friday';

  async function revisionOfTaskRun(readers: (userId: Id) => boolean) {
    const projectId = (await api<{ project: { id: Id } }>('POST', '/api/projects', ala.token, { name: `P ${crypto.randomUUID().slice(0, 6)}` })).body.project.id;
    const conversation = { channelId: crypto.randomUUID(), messageId: crypto.randomUUID(), threadId: null };
    const task = await tasks.createTask({ orgId, projectId, title: 'Launch', context: { conversation: { ...conversation, transcript: '' } } }, { kind: 'user', id: ala.id });
    tasks.conversation = (reader) => (reader.kind === 'person' && readers(reader.userId) ? { readable: true, transcript: SECRET } : { readable: false });
    const graph = pickGraph();
    graph.nodes.find((x) => x.id === 'work')!.config['instruction'] = 'Work on {{task.context.conversation.transcript}}';
    graph.nodes.find((x) => x.id === 'after')!.config['instruction'] = 'Path A for {{transcript}}';
    const started = (await api<{ run: WorkflowRunView }>('POST', `/api/workflows/${await decideAndReportWorkflow(graph)}/runs`, ala.token, { taskId: task.id })).body.run;
    const original = await waitFor(started.id, settled);
    expect(callsOf(original.id)[0]!.options.prompt).toContain(SECRET);
    const revision = await waitFor((await revise(original.id, { key: 'A' })).run.id, settled);
    const stored = await t.db`SELECT r.context, s.input, s.output, s.log FROM workflow_runs r JOIN workflow_steps s ON s.run_id = r.id WHERE r.id = ${revision.id}`;
    return { views: JSON.stringify([original, revision]), stored: JSON.stringify(stored), prompt: callsOf(revision.id).at(-1)!.options.prompt };
  }

  it('stays for a person who may read it', async () => {
    const { views, prompt } = await revisionOfTaskRun(() => true);
    expect(prompt).toContain(SECRET);
    expect(views).not.toContain(SECRET);
  });

  it('is left out of the whole revision for a person who may not', async () => {
    const { views, stored, prompt } = await revisionOfTaskRun((userId) => userId === ala.id);
    expect(prompt).not.toContain(SECRET);
    expect(stored).not.toContain(SECRET);
    expect(views).not.toContain(SECRET);
  });
});
