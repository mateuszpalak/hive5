import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AgentsService,
  ChatService,
  HiveEventMap,
  Id,
  KnowledgeService,
  MarketplaceService,
  TasksService,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
  WorkflowNodeKind,
  WorkflowRun,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { WorkflowEngine } from './engine.ts';
import { approvalChanges } from './graph.ts';
import { workflowsInternals } from './index.ts';
import { deriveRunStatus } from './planner.ts';
import { agentFixture, FakeAgents, FakeChat, FakeKnowledge, FakeMarketplace, FakeTasks } from './test-fakes.ts';
import type { WorkflowRunView } from './types.ts';

let t: TestApp;
let owner: { token: string; id: Id };
let member: { token: string; id: Id };
let orgId: Id;
let projectId: Id;
const agents = new FakeAgents();
const marketplace = new FakeMarketplace();
let tasks: FakeTasks;
const events: { type: string; payload: unknown }[] = [];

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}, label = id): WorkflowNode => ({ id, kind, label, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string, condition?: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target, ...(condition ? { condition } : {}) });

const engine = (): WorkflowEngine => workflowsInternals.get(t.services)!.engine;
/** a new engine on the same database = the server process after a restart */
const restarted = (): WorkflowEngine => new WorkflowEngine(workflowsInternals.get(t.services)!.ctx);

async function createWorkflow(graph: WorkflowGraph, token = owner.token, name = 'Reliability'): Promise<Id> {
  const res = await t.app.inject({ method: 'POST', url: '/api/workflows', headers: t.bearer(token), payload: { name, graph } });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { workflow: { id: Id } }).workflow.id;
}

async function start(workflowId: Id, body: Record<string, unknown> = {}): Promise<WorkflowRunView> {
  const res = await t.app.inject({ method: 'POST', url: `/api/workflows/${workflowId}/runs`, headers: t.bearer(owner.token), payload: body });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { run: WorkflowRunView }).run;
}

const getRun = async (runId: Id) => (await t.services.workflows.getRun(runId)) as WorkflowRunView;

async function waitFor(runId: Id, pred: (r: WorkflowRunView) => boolean, eng: WorkflowEngine = engine(), timeoutMs = 6000): Promise<WorkflowRunView> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await eng.idle();
    const run = await getRun(runId);
    if (pred(run)) return run;
    if (Date.now() > deadline) throw new Error(`timeout; run ${run.status}: ${JSON.stringify(run.steps.map((s) => [s.nodeId, s.attempt, s.status]))}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

function attempts(run: WorkflowRun, nodeId: string) {
  return run.steps.filter((s) => s.nodeId === nodeId).sort((a, b) => a.attempt - b.attempt);
}
const latest = (run: WorkflowRun, nodeId: string) => attempts(run, nodeId).at(-1)!;
const metaOf = (step: WorkflowRun['steps'][number]) => (step as { meta?: Record<string, unknown> }).meta ?? {};

const actionGraph = (action = 'github.comment'): WorkflowGraph => ({
  nodes: [n('start', 'start'), n('comment', 'action', { action, params: { repo: 'acme/hive', number: 7, body: 'Review' } }), n('end', 'end')],
  edges: [e('start', 'comment'), e('comment', 'end')],
});

/** Start a run whose action call never returns, i.e. the process "dies" mid-call. */
async function crashDuringAction(workflowId: Id): Promise<WorkflowRunView> {
  marketplace.hangNext = 1;
  const before = marketplace.actions.length;
  const r = await start(workflowId);
  await waitFor(r.id, (x) => marketplace.actions.length > before && typeof metaOf(latest(x, 'comment'))['actionStartedAt'] === 'string');
  return r;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
  tasks = new FakeTasks(t.bus);
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  t.services.provide('knowledge', new FakeKnowledge() as unknown as KnowledgeService);
  t.services.provide('marketplace', marketplace as unknown as MarketplaceService);
  t.services.provide('tasks', tasks as unknown as TasksService);
  t.bus.onAny((type, payload) => {
    events.push({ type, payload });
  });
  const a = await t.login('ala@example.com', 'Ala');
  owner = { token: a.token, id: a.user.id };
  const b = await t.login('bob@example.com', 'Bob');
  member = { token: b.token, id: b.user.id };
  const orgs = (await t.app.inject({ method: 'GET', url: '/api/orgs', headers: t.bearer(owner.token) })).json() as { orgs: { id: Id }[] };
  orgId = orgs.orgs[0]!.id;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Hive5' } });
  projectId = (p.json() as { project: { id: Id } }).project.id;
});

afterAll(() => t.close());

describe('idempotent workflow actions', () => {
  it('gives every step attempt an idempotency key', async () => {
    const id = await createWorkflow(actionGraph());
    const r = await start(id);
    const run = await waitFor(r.id, (x) => x.status === 'succeeded');
    expect(latest(run, 'comment').idempotencyKey).toBe(`${r.id}:comment:1`);
    expect(marketplace.actions.at(-1)!.input['idempotencyKey']).toBe(`${r.id}:comment:1`);
  });

  it('after a crash: an action the integration finds is not run again', async () => {
    const id = await createWorkflow(actionGraph());
    const r = await crashDuringAction(id);
    marketplace.checks['github.comment'] = (_input, key) => ({ status: 'found', output: { commentId: 99, url: `https://x/${key}` } });
    const calls = marketplace.actions.length;
    const fresh = restarted();
    await fresh.recover();
    const run = await waitFor(r.id, (x) => x.status === 'succeeded', fresh);
    expect(marketplace.actions.length).toBe(calls);
    expect(marketplace.checkCalls.at(-1)).toEqual({ action: 'github.comment', key: `${r.id}:comment:1` });
    expect(latest(run, 'comment')).toMatchObject({ attempt: 1, status: 'succeeded', output: { commentId: 99, idempotent: true, recovered: true } });
    expect(latest(run, 'comment').log).toContain('was done before the restart');
    delete marketplace.checks['github.comment'];
  });

  it('after a crash: an action that provably did not happen is re-run with the same key', async () => {
    const id = await createWorkflow(actionGraph());
    const r = await crashDuringAction(id);
    marketplace.checks['github.comment'] = () => ({ status: 'not_found' });
    const fresh = restarted();
    await fresh.recover();
    const run = await waitFor(r.id, (x) => x.status === 'succeeded', fresh);
    const steps = attempts(run, 'comment');
    expect(steps.map((s) => [s.attempt, s.status])).toEqual([
      [1, 'failed'],
      [2, 'succeeded'],
    ]);
    // the new attempt inherits the key → the plugin marks the comment the same way
    expect(steps[1]!.idempotencyKey).toBe(`${r.id}:comment:1`);
    expect(marketplace.actions.at(-1)!.input['idempotencyKey']).toBe(`${r.id}:comment:1`);
    delete marketplace.checks['github.comment'];
  });

  it('after a crash: an unverifiable action waits for a person ("Review manually") → Retry', async () => {
    const id = await createWorkflow(actionGraph());
    const r = await crashDuringAction(id);
    events.length = 0;
    const fresh = restarted();
    await fresh.recover();
    let run = await waitFor(r.id, (x) => x.status === 'blocked', fresh);
    const step = latest(run, 'comment');
    expect(step.status).toBe('needs_review');
    expect(step.review?.reason).toMatch(/cannot check/);
    expect(deriveRunStatus(new Map([['comment', { status: 'needs_review', attempt: 1 }]]))).toBe('blocked');
    const requested = events.find((ev) => ev.type === 'workflow.review.requested')?.payload as HiveEventMap['workflow.review.requested'];
    expect(requested).toMatchObject({ runId: r.id, nodeId: 'comment' });
    expect(requested.reviewerIds).toContain(owner.id);
    expect(events.some((ev) => ev.type === 'notification')).toBe(true);

    // only the run principal or an admin decides
    const denied = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/steps/comment/review`, headers: t.bearer(member.token), payload: { decision: 'accept' } });
    expect(denied.statusCode).toBe(403);
    const before = marketplace.actions.length;
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/workflows/runs/${r.id}/steps/comment/review`,
      headers: t.bearer(owner.token),
      payload: { decision: 'retry', comment: 'Checked: no comment' },
    });
    expect(res.statusCode, res.body).toBe(200);
    run = await waitFor(r.id, (x) => x.status === 'succeeded');
    expect(marketplace.actions.length).toBe(before + 1);
    const steps = attempts(run, 'comment');
    expect(steps.map((s) => s.status)).toEqual(['failed', 'succeeded']);
    expect(steps[0]!.review).toMatchObject({ decision: 'retry', decidedBy: owner.id, comment: 'Checked: no comment' });
    expect(steps[1]!.idempotencyKey).toBe(`${r.id}:comment:1`);
  });

  it('"Mark as done" continues the run without calling the integration', async () => {
    const id = await createWorkflow(actionGraph());
    const r = await crashDuringAction(id);
    const fresh = restarted();
    await fresh.recover();
    await waitFor(r.id, (x) => x.status === 'blocked', fresh);
    const before = marketplace.actions.length;
    const bad = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/steps/comment/review`, headers: t.bearer(owner.token), payload: { decision: 'reject' } });
    expect(bad.statusCode).toBe(400); // a rejection needs a reason
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/workflows/runs/${r.id}/steps/comment/review`,
      headers: t.bearer(owner.token),
      payload: { decision: 'accept', comment: 'The comment is on GitHub' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const run = await waitFor(r.id, (x) => x.status === 'succeeded');
    expect(marketplace.actions.length).toBe(before);
    expect(latest(run, 'comment')).toMatchObject({ attempt: 1, status: 'succeeded', output: { manual: true, reviewedBy: owner.id } });
    const again = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/steps/comment/review`, headers: t.bearer(owner.token), payload: { decision: 'accept' } });
    expect(again.statusCode).toBe(409);
  });

  it('"Reject" fails the step and the run', async () => {
    const id = await createWorkflow(actionGraph());
    const r = await crashDuringAction(id);
    const fresh = restarted();
    await fresh.recover();
    await waitFor(r.id, (x) => x.status === 'blocked', fresh);
    await engine().reviewStep({ runId: r.id, nodeId: 'comment', decision: 'reject', comment: 'The comment was wrong', actingUserId: owner.id });
    const run = await waitFor(r.id, (x) => x.status === 'failed');
    expect(latest(run, 'comment').error).toBe('Rejected after review: The comment was wrong');
  });

  it('a retried action call looks for an effect of the failed try first', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('comment', 'action', { action: 'github.comment', params: { repo: 'acme/hive', number: 8, body: 'x' }, retries: 2 }), n('end', 'end')],
      edges: [e('start', 'comment'), e('comment', 'end')],
    });
    // the first call "fails" (e.g. timeout) although GitHub stored the comment
    marketplace.failNext = 1;
    marketplace.checks['github.comment'] = () => ({ status: 'found', output: { commentId: 5 } });
    const before = marketplace.actions.length;
    const r = await start(id);
    const run = await waitFor(r.id, (x) => x.status === 'succeeded', engine(), 10_000);
    expect(marketplace.actions.length).toBe(before + 1);
    expect(latest(run, 'comment').output).toMatchObject({ commentId: 5, idempotent: true });
    delete marketplace.checks['github.comment'];
  });

  it('built-in hive.create_task is idempotent across a crash', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('mk', 'action', { action: 'hive.create_task', params: { title: 'Z workflow', projectId } }), n('end', 'end')],
      edges: [e('start', 'mk'), e('mk', 'end')],
    });
    const r = await start(id);
    const run = await waitFor(r.id, (x) => x.status === 'succeeded');
    const out = latest(run, 'mk').output as { taskId: Id; reused: boolean };
    expect(out.reused).toBe(false);
    // the same attempt (same key) again: finds the task instead of creating a second one
    const check = await (await import('./executors.ts')).checkActionEffect(workflowsInternals.get(t.services)!.ctx, { orgId } as never, 'hive.create_task', { title: 'Z workflow' }, `${r.id}:mk:1`);
    expect(check).toMatchObject({ status: 'found', output: { taskId: out.taskId } });
    const none = await (await import('./executors.ts')).checkActionEffect(workflowsInternals.get(t.services)!.ctx, { orgId } as never, 'hive.post_message', {}, 'x');
    expect(none.status).toBe('unknown');
  });

  it('re-attaches to an agent run that survived the restart', async () => {
    const slow = agents.add(agentFixture(orgId, 'survivor'), () => ({ hang: true }));
    const id = await createWorkflow({ nodes: [n('start', 'start'), n('work', 'agent', { agentId: slow.id, instruction: 'x' }), n('end', 'end')], edges: [e('start', 'work'), e('work', 'end')] });
    const r = await start(id);
    // The "crash" may only happen once the step has stored the agent run id: recovery finds the
    // surviving agent run through `meta.agentRunId`. The executor writes it after `runAgent`
    // returns, and `engine.idle()` does not wait for that write, so a recorded agent call alone
    // is not enough (PLQ-489).
    const crashed = await waitFor(r.id, (x) => typeof metaOf(latest(x, 'work'))['agentRunId'] === 'string');
    expect(latest(crashed, 'work').status).toBe('running');
    expect(agents.callsFor('survivor')).toHaveLength(1);
    const agentRunId = agents.callsFor('survivor')[0]!.runId;
    expect(metaOf(latest(crashed, 'work'))['agentRunId']).toBe(agentRunId);
    expect(agents.callsFor('survivor')[0]!.options.idempotencyKey).toBe(`${r.id}:work:1`);
    const fresh = restarted();
    await fresh.recover();
    // attempt 2 exists as soon as recover() returns, but its executor calls `runAgent` later:
    // wait until attempt 2 has stored the agent run it joined
    await waitFor(r.id, (x) => attempts(x, 'work').length === 2 && metaOf(latest(x, 'work'))['agentRunId'] === agentRunId, fresh);
    expect(agents.reattached).toContain(agentRunId);
    expect(agents.callsFor('survivor')).toHaveLength(1); // no second agent run
    agents.finish(agentRunId, 'finished on the device');
    const run = await waitFor(r.id, (x) => x.status === 'succeeded', fresh);
    expect(latest(run, 'work')).toMatchObject({ attempt: 2, status: 'succeeded', idempotencyKey: `${r.id}:work:1`, output: { result: 'finished on the device' } });
  });

  it('starting a run twice with the same idempotency key returns the same run', async () => {
    const id = await createWorkflow(actionGraph('hive.set'));
    const [a, b] = await Promise.all([start(id, { idempotencyKey: 'klik-1' }), start(id, { idempotencyKey: 'klik-1' })]);
    expect(a.id).toBe(b.id);
    const c = await t.services.workflows.startRun({ workflowId: id, orgId, startedBy: { kind: 'system' }, idempotencyKey: 'automation:1' });
    const d = await t.services.workflows.startRun({ workflowId: id, orgId, startedBy: { kind: 'system' }, idempotencyKey: 'automation:1' });
    expect(c.id).toBe(d.id);
    expect(c.id).not.toBe(a.id);
  });
});

describe('approval gates are protected', () => {
  const gated = (approvers: unknown = 'starter', criteria = 'Plan ma testy'): WorkflowGraph => ({
    nodes: [n('start', 'start'), n('gate', 'approval', { approvers: approvers as never, criteria }, 'Plan approval'), n('end', 'end')],
    edges: [e('start', 'gate'), e('gate', 'end')],
  });

  it('detects removed and weakened gates', () => {
    expect(approvalChanges(gated(), gated())).toEqual([]);
    expect(approvalChanges(gated(), { ...gated(), nodes: gated().nodes.map((x) => (x.id === 'gate' ? { ...x, label: 'New name', position: { x: 5, y: 5 } } : x)) })).toEqual([]);
    expect(approvalChanges(gated(['a', 'b']), gated(['b', 'a']))).toEqual([]);
    expect(approvalChanges(gated(), gated('project_admins'))).toEqual([{ nodeId: 'gate', label: 'Plan approval', change: 'changed', fields: ['approvers'] }]);
    expect(approvalChanges(gated(), gated('starter', 'Inne'))[0]!.fields).toEqual(['criteria']);
    expect(approvalChanges(gated(), { nodes: [n('start', 'start'), n('end', 'end')], edges: [e('start', 'end')] })[0]!.change).toBe('removed');
    const rerouted = gated();
    rerouted.edges = [e('start', 'gate'), e('gate', 'end', 'reject')];
    expect(approvalChanges(gated(), rerouted)[0]!.fields).toEqual(['edges']);
    // adding a gate is fine
    expect(approvalChanges({ nodes: [n('start', 'start'), n('end', 'end')], edges: [] }, gated())).toEqual([]);
  });

  it('a member (even the author) cannot change approvers or criteria; an admin can', async () => {
    const id = await createWorkflow(gated(), member.token, 'Workflow Boba');
    const put = (token: string, graph: WorkflowGraph) => t.app.inject({ method: 'PUT', url: `/api/workflows/${id}`, headers: t.bearer(token), payload: { graph } });
    const approvers = await put(member.token, gated([member.id]));
    expect(approvers.statusCode).toBe(403);
    expect(approvers.json().error.message).toContain('needs admin permissions');
    expect((await put(member.token, gated('starter', 'No criteria'))).statusCode).toBe(403);
    expect((await put(member.token, { nodes: [n('start', 'start'), n('end', 'end')], edges: [e('start', 'end')] })).statusCode).toBe(403);
    // other changes stay possible for the author
    const withAgent = gated();
    withAgent.nodes.push(n('notify', 'action', { action: 'hive.notify', params: { userIds: 'starter' } }));
    withAgent.edges = [e('start', 'notify'), e('notify', 'gate'), e('gate', 'end')];
    expect((await put(member.token, withAgent)).statusCode).toBe(200);
    // admin (owner) may change the gate
    const admin = await put(owner.token, { ...withAgent, nodes: withAgent.nodes.map((x) => (x.id === 'gate' ? { ...x, config: { ...x.config, approvers: 'project_admins' } } : x)) });
    expect(admin.statusCode, admin.body).toBe(200);
  });
});
