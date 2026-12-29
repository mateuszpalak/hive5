import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { workflowRunResponseSchema } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';
import { WorkflowEngine } from './engine.ts';
import { MAX_ITERATIONS_CEILING } from './engine/complete.ts';
import { normalizeGraph, validateGraph } from './graph.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeKnowledge, FakeMarketplace, FakeTasks } from './test-fakes.ts';
import type { WorkflowRunView } from './types.ts';

let t: TestApp;
let owner: { token: string; id: Id };
let member: { token: string; id: Id };
let orgId: Id;
let projectId: Id;
const agents = new FakeAgents();
const chat = new FakeChat();
const knowledge = new FakeKnowledge();
const marketplace = new FakeMarketplace();
let tasks: FakeTasks;
const events: { type: string; payload: unknown }[] = [];

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}, label = id): WorkflowNode => ({ id, kind, label, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string, condition?: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target, ...(condition ? { condition } : {}) });

function engine(): WorkflowEngine {
  return workflowsInternals.get(t.services)!.engine;
}

async function createWorkflow(graph: WorkflowGraph, name = 'Test'): Promise<Id> {
  const res = await t.app.inject({ method: 'POST', url: '/api/workflows', headers: t.bearer(owner.token), payload: { name, graph } });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { workflow: { id: Id } }).workflow.id;
}

async function start(workflowId: Id, body: Record<string, unknown> = {}, token = owner.token): Promise<WorkflowRunView> {
  const res = await t.app.inject({ method: 'POST', url: `/api/workflows/${workflowId}/runs`, headers: t.bearer(token), payload: body });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { run: WorkflowRunView }).run;
}

async function getRun(runId: Id): Promise<WorkflowRunView> {
  return (await t.services.workflows.getRun(runId)) as WorkflowRunView;
}

async function waitFor(runId: Id, pred: (r: WorkflowRunView) => boolean, timeoutMs = 5000): Promise<WorkflowRunView> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await engine().idle();
    const run = await getRun(runId);
    if (pred(run)) return run;
    if (Date.now() > deadline) throw new Error(`timeout; run status ${run.status}: ${JSON.stringify(current(run))}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const settled = (r: WorkflowRun) => ['succeeded', 'failed', 'cancelled', 'blocked'].includes(r.status);

function current(run: WorkflowRun): Record<string, { status: string; attempt: number; output: unknown; error: string | null; log: string }> {
  const out: Record<string, { status: string; attempt: number; output: unknown; error: string | null; log: string }> = {};
  for (const s of run.steps) {
    const prev = out[s.nodeId];
    if (!prev || prev.attempt < s.attempt) out[s.nodeId] = { status: s.status, attempt: s.attempt, output: s.output, error: s.error, log: s.log };
  }
  return out;
}

function statuses(run: WorkflowRun): Record<string, string> {
  return Object.fromEntries(Object.entries(current(run)).map(([k, v]) => [k, v.status]));
}

async function decide(runId: Id, nodeId: string, decision: 'approve' | 'reject', comment?: string, token = owner.token) {
  return t.app.inject({ method: 'POST', url: `/api/workflows/runs/${runId}/approvals/${nodeId}`, headers: t.bearer(token), payload: { decision, ...(comment ? { comment } : {}) } });
}

const runners = new FakeRunners();
let memberDevice: Id;

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
  tasks = new FakeTasks(t.bus);
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chatAgents', agents as unknown as AgentsService);
  t.services.provide('chat', chat as unknown as ChatService);
  t.services.provide('knowledge', knowledge as unknown as KnowledgeService);
  t.services.provide('marketplace', marketplace as unknown as MarketplaceService);
  t.services.provide('tasks', tasks as unknown as TasksService);
  t.services.provide('chatTasks', tasks as unknown as TasksService);
  t.services.provide('agentTasks', tasks as unknown as TasksService);
  t.bus.onAny((type, payload) => {
    events.push({ type, payload });
  });
  const a = await t.login('ala@example.com', 'Ala');
  owner = { token: a.token, id: a.user.id };
  const b = await t.login('bob@example.com', 'Bob');
  member = { token: b.token, id: b.user.id };
  const orgs = (await t.app.inject({ method: 'GET', url: '/api/orgs', headers: t.bearer(owner.token) })).json() as { orgs: { id: Id }[] };
  orgId = orgs.orgs[0]!.id;
  memberDevice = runners.add(member.id, orgId).id;
  runners.add(owner.id, orgId);
  t.services.provide('runners', runners.service());
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Hive5' } });
  projectId = (p.json() as { project: { id: Id } }).project.id;
  agents.add(agentFixture(orgId, 'writer', 'Writer'), (opts) => ({ result: `Document for: ${opts.prompt.split('\n')[0]}` }));
  agents.add(agentFixture(orgId, 'broken'), () => ({ error: 'The tool returned an error' }));
});

afterAll(() => t.close());

beforeEach(() => {
  events.length = 0;
});

describe('definitions', () => {
  it('creates, versions and validates workflow definitions', async () => {
    const id = await createWorkflow({ nodes: [n('start', 'start'), n('end', 'end')], edges: [e('start', 'end')] }, 'Versioned');
    const put = await t.app.inject({
      method: 'PUT',
      url: `/api/workflows/${id}`,
      headers: t.bearer(owner.token),
      payload: { graph: { nodes: [n('start', 'start'), n('x', 'condition', { expression: 'a ==' }), n('end', 'end')], edges: [e('start', 'x'), e('x', 'end')] }, note: 'added a condition' },
    });
    expect(put.statusCode).toBe(200);
    const body = put.json() as { workflow: { version: number }; issues: { level: string }[] };
    expect(body.workflow.version).toBe(2);
    expect(body.issues.some((i) => i.level === 'error')).toBe(true);
    const rename = await t.app.inject({ method: 'PUT', url: `/api/workflows/${id}`, headers: t.bearer(owner.token), payload: { name: 'New name' } });
    expect((rename.json() as { workflow: { version: number; name: string } }).workflow).toMatchObject({ version: 2, name: 'New name' });
    const detail = (await t.app.inject({ method: 'GET', url: `/api/workflows/${id}`, headers: t.bearer(owner.token) })).json() as { versions: { version: number; note: string }[] };
    expect(detail.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(detail.versions[0]!.note).toBe('added a condition');
    const v1 = (await t.app.inject({ method: 'GET', url: `/api/workflows/${id}/versions/1`, headers: t.bearer(owner.token) })).json() as { version: { graph: WorkflowGraph } };
    expect(v1.version.graph.nodes).toHaveLength(2);
    const run = await t.app.inject({ method: 'POST', url: `/api/workflows/${id}/runs`, headers: t.bearer(owner.token), payload: {} });
    expect(run.statusCode).toBe(400);
    expect(run.json().error.message).toMatch(/has errors/);
  });

  it('creates from templates, lists, duplicates and archives', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/workflows', headers: t.bearer(owner.token), payload: { name: 'Feature', templateId: 'feature-delivery' } });
    expect(res.statusCode).toBe(201);
    const wf = (res.json() as { workflow: { id: Id; slug: string; graph: WorkflowGraph } }).workflow;
    expect(wf.slug).toBe('feature');
    expect(wf.graph.nodes.length).toBeGreaterThan(8);
    const dup = await t.app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/duplicate`, headers: t.bearer(owner.token) });
    expect((dup.json() as { workflow: { name: string; slug: string } }).workflow).toMatchObject({ name: 'Feature (copy)', slug: 'feature-copy' });
    expect((await t.app.inject({ method: 'DELETE', url: `/api/workflows/${wf.id}`, headers: t.bearer(member.token) })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/workflows/${wf.id}`, headers: t.bearer(owner.token) })).statusCode).toBe(204);
    const list = (await t.app.inject({ method: 'GET', url: '/api/workflows', headers: t.bearer(owner.token) })).json() as { workflows: { id: Id }[] };
    expect(list.workflows.some((w) => w.id === wf.id)).toBe(false);
    const templates = (await t.app.inject({ method: 'GET', url: '/api/workflows/templates', headers: t.bearer(owner.token) })).json() as { templates: unknown[] };
    expect(templates.templates.length).toBeGreaterThanOrEqual(4);
  });

  it('exposes a catalog of agents, members and actions for the editor', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/workflows/catalog', headers: t.bearer(owner.token) });
    expect(res.statusCode).toBe(200);
    const cat = res.json() as { agents: { slug: string }[]; members: { id: Id }[]; actions: { name: string }[] };
    expect(cat.agents.map((a) => a.slug)).toContain('writer');
    expect(cat.members.map((m) => m.id)).toEqual(expect.arrayContaining([owner.id, member.id]));
    expect(cat.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['hive.post_message', 'hive.set']));
  });
});

describe('engine', () => {
  it('runs a linear agent workflow with templating and saves artifacts to knowledge', async () => {
    const id = await createWorkflow({
      nodes: [
        n('start', 'start'),
        n('prd', 'agent', { agentSlug: 'writer', instruction: 'PRD for {{task.title}} ({{context.extra}})', artifact: { name: 'prd', title: 'PRD: {{task.title}}' } }),
        n('summary', 'agent', { agentSlug: 'writer', instruction: 'Summary: {{steps.prd.result}} / prev={{prev.result}}' }),
        n('end', 'end'),
      ],
      edges: [e('start', 'prd'), e('prd', 'summary'), e('summary', 'end')],
    });
    const task = await tasks.createTask({ orgId, projectId, title: 'Google login' }, { kind: 'user', id: owner.id });
    const started = await start(id, { taskId: task.id, context: { extra: 'urgent' } });
    expect(started.projectId).toBe(projectId);
    expect(started.context['task']).toMatchObject({ title: 'Google login', number: task.number });
    const run = await waitFor(started.id, settled);
    expect(run.status).toBe('succeeded');
    expect(statuses(run)).toEqual({ start: 'succeeded', prd: 'succeeded', summary: 'succeeded', end: 'succeeded' });
    const calls = agents.callsFor('writer').slice(-2);
    expect(calls[0]!.options.prompt.startsWith('PRD for Google login (urgent)')).toBe(true);
    expect(calls[0]!.options.actingUserId).toBe(owner.id);
    expect(calls[0]!.options.context).toMatchObject({ workflowRunId: run.id, workflowNodeId: 'prd', taskId: task.id, projectId, runTitle: 'prd: Google login' });
    expect(calls[1]!.options.prompt).toContain('Summary: Document for: PRD for Google login');
    expect(calls[1]!.options.prompt).toContain('prev=Document for');
    const prd = current(run)['prd']!;
    expect(prd.log).toContain('Starting the agent Writer');
    expect(prd.log).toContain('tool: search_knowledge');
    const doc = knowledge.docs.find((d) => d.title === 'PRD: Google login');
    expect(doc).toMatchObject({ type: 'artifact', scope: { kind: 'project', projectId } });
    const detail = (await t.app.inject({ method: 'GET', url: `/api/workflows/runs/${run.id}`, headers: t.bearer(owner.token) })).json() as {
      artifacts: { name: string; docId: Id }[];
      graph: WorkflowGraph;
    };
    expect(detail.artifacts).toEqual([expect.objectContaining({ name: 'prd', docId: doc!.id })]);
    expect(detail.graph.nodes).toHaveLength(4);
    await engine().idle();
    const links = tasks.tasks.get(task.id)!.links;
    expect(links).toEqual(
      expect.arrayContaining([
        { kind: 'workflow_run', runId: run.id },
        { kind: 'knowledge', docId: doc!.id },
      ]),
    );
    const stepEvents = events.filter((ev) => ev.type === 'workflow.step.updated') as { payload: HiveEventMap['workflow.step.updated'] }[];
    expect(stepEvents.some((ev) => ev.payload.step.nodeId === 'prd' && ev.payload.step.status === 'running')).toBe(true);
    expect(stepEvents.some((ev) => ev.payload.step.nodeId === 'prd' && ev.payload.step.status === 'succeeded')).toBe(true);
    expect(events.some((ev) => ev.type === 'workflow.run.updated' && (ev.payload as HiveEventMap['workflow.run.updated']).run.status === 'succeeded')).toBe(true);
  });

  it('blocks on an approval gate, notifies approvers and enforces permissions and artifacts', async () => {
    const id = await createWorkflow({
      nodes: [
        n('start', 'start'),
        n('gate', 'approval', { approvers: [owner.id], criteria: 'Document for {{task.title}} ready', requiredArtifacts: ['spec'], title: 'Spec approval' }),
        n('end', 'end'),
      ],
      edges: [e('start', 'gate'), e('gate', 'end')],
    });
    const task = await tasks.createTask({ orgId, projectId, title: 'Payments' }, { kind: 'user', id: owner.id });
    const started = await start(id, { taskId: task.id });
    const run = await waitFor(started.id, settled);
    expect(run.status).toBe('blocked');
    expect(statuses(run)['gate']).toBe('blocked');
    const requested = events.find((ev) => ev.type === 'workflow.approval.requested')?.payload as HiveEventMap['workflow.approval.requested'];
    expect(requested).toMatchObject({ runId: run.id, nodeId: 'gate', approverIds: [owner.id], title: 'Spec approval', criteria: 'Document for Payments ready' });
    expect(events.some((ev) => ev.type === 'notification' && (ev.payload as HiveEventMap['notification']).notification.kind === 'approval')).toBe(true);
    const dm = chat.messages.find((m) => m.metadata?.['workflowRunId'] === run.id);
    expect(dm).toBeUndefined();

    const inbox = (await t.app.inject({ method: 'GET', url: '/api/workflows/approvals/pending', headers: t.bearer(owner.token) })).json() as { approvals: { runId: Id }[] };
    expect(inbox.approvals.some((a) => a.runId === run.id)).toBe(true);
    const bobInbox = (await t.app.inject({ method: 'GET', url: '/api/workflows/approvals/pending', headers: t.bearer(member.token) })).json() as { approvals: unknown[] };
    expect(bobInbox.approvals).toHaveLength(0);

    expect((await decide(run.id, 'gate', 'approve', undefined, member.token)).statusCode).toBe(403);
    expect((await decide(run.id, 'gate', 'reject')).statusCode).toBe(400);
    const missing = await decide(run.id, 'gate', 'approve');
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.message).toMatch(/Missing required artifacts: spec/);

    const art = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${run.id}/artifacts`, headers: t.bearer(owner.token), payload: { name: 'spec', body: '# Spec' } });
    expect(art.statusCode).toBe(201);
    const ok = await decide(run.id, 'gate', 'approve', 'Looks good');
    expect(ok.statusCode).toBe(200);
    const done = await waitFor(run.id, settled);
    expect(done.status).toBe('succeeded');
    expect(current(done)['gate']!.output).toMatchObject({ decision: 'approve', comment: 'Looks good', decidedBy: owner.id, decidedByName: 'Ala' });
    expect(events.some((ev) => ev.type === 'workflow.approval.decided')).toBe(true);
    expect((await decide(run.id, 'gate', 'approve')).statusCode).toBe(409);
  });

  it('routes a rejection back to the agent, feeding the comment into the next attempt', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('work', 'agent', { agentSlug: 'writer', instruction: 'Write a text' }), n('gate', 'approval', { approvers: 'starter', criteria: 'ok' }), n('end', 'end')],
      edges: [e('start', 'work'), e('work', 'gate'), e('gate', 'end', 'approve'), e('gate', 'work', 'reject')],
    });
    const before = agents.callsFor('writer').length;
    const r = await start(id);
    let run = await waitFor(r.id, settled);
    expect(run.status).toBe('blocked');
    const writer = agents.agents.find((a) => a.slug === 'writer')!;
    expect(chat.dms.at(-1)?.members).toEqual([
      { kind: 'user', id: owner.id },
      { kind: 'agent', id: writer.id },
    ]);
    expect((await decide(run.id, 'gate', 'reject', 'Too short, add examples')).statusCode).toBe(200);
    run = await waitFor(run.id, (x) => settled(x) && current(x)['gate']!.attempt === 2);
    expect(run.status).toBe('blocked');
    const cur = current(run);
    expect(cur['work']).toMatchObject({ status: 'succeeded', attempt: 2 });
    expect(cur['gate']).toMatchObject({ status: 'blocked', attempt: 2 });
    expect(cur['end']).toMatchObject({ status: 'pending' });
    const calls = agents.callsFor('writer').slice(before);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.options.prompt).toContain('Too short, add examples');
    expect(
      run.steps
        .filter((s) => s.nodeId === 'gate')
        .map((s) => s.attempt)
        .sort(),
    ).toEqual([1, 2]);
    expect((await decide(run.id, 'gate', 'approve', undefined, member.token)).statusCode).toBe(403);
    expect((await decide(run.id, 'gate', 'approve')).statusCode).toBe(200);
    run = await waitFor(run.id, settled);
    expect(run.status).toBe('succeeded');
  });

  it('fails the run on rejection when there is no reject path', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('gate', 'approval', { approvers: 'starter', criteria: 'ok' }), n('end', 'end')],
      edges: [e('start', 'gate'), e('gate', 'end')],
    });
    const r = await start(id);
    await waitFor(r.id, settled);
    await decide(r.id, 'gate', 'reject', 'Not this time');
    const run = await waitFor(r.id, settled);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/Rejected: Not this time/);
    expect(statuses(run)).toMatchObject({ gate: 'failed', end: 'pending' });
  });

  it("requires every approver in 'all' mode", async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('gate', 'approval', { approvers: [owner.id, member.id], mode: 'all', criteria: 'ok' }), n('end', 'end')],
      edges: [e('start', 'gate'), e('gate', 'end')],
    });
    const r = await start(id);
    await waitFor(r.id, settled);
    const dm = chat.messages.find((m) => m.metadata?.['workflowRunId'] === r.id);
    expect(dm?.body).toContain('Approval request');
    expect(dm?.author).toEqual({ kind: 'system' });
    expect(
      chat.dms.some(
        (d) =>
          JSON.stringify(d.members) ===
          JSON.stringify([
            { kind: 'user', id: member.id },
            { kind: 'user', id: owner.id },
          ]),
      ),
    ).toBe(true);
    expect((await decide(r.id, 'gate', 'approve', undefined, member.token)).statusCode).toBe(200);
    let run = await getRun(r.id);
    expect(run.status).toBe('blocked');
    expect(current(run)['gate']!.log).toContain('Approval (1/2)');
    expect((await decide(r.id, 'gate', 'approve', undefined, member.token)).statusCode).toBe(409);
    expect((await decide(r.id, 'gate', 'approve')).statusCode).toBe(200);
    run = await waitFor(r.id, settled);
    expect(run.status).toBe('succeeded');
  });

  it('evaluates condition nodes and skips the dead branch', async () => {
    const id = await createWorkflow({
      nodes: [
        n('start', 'start'),
        n('cond', 'condition', { expression: 'task.priority in ["high", "urgent"]' }),
        n('fast', 'action', { action: 'hive.set', params: { values: { lane: 'fast' } } }),
        n('slow', 'action', { action: 'hive.set', params: { values: { lane: 'slow' } } }),
        n('report', 'agent', { agentSlug: 'writer', instruction: 'Lane: {{lane}} / {{context.lane}}', join: 'any' }),
        n('end', 'end'),
      ],
      edges: [e('start', 'cond'), e('cond', 'fast', 'true'), e('cond', 'slow', 'false'), e('fast', 'report'), e('slow', 'report'), e('report', 'end')],
    });
    const task = await tasks.createTask({ orgId, projectId, title: 'Outage', priority: 'urgent' }, { kind: 'user', id: owner.id });
    const r = await start(id, { taskId: task.id });
    const run = await waitFor(r.id, settled);
    expect(run.status).toBe('succeeded');
    expect(statuses(run)).toEqual({ start: 'succeeded', cond: 'succeeded', fast: 'succeeded', slow: 'skipped', report: 'succeeded', end: 'succeeded' });
    expect(current(run)['cond']!.output).toMatchObject({ result: true });
    expect(run.context['lane']).toBe('fast');
    expect(agents.callsFor('writer').at(-1)!.options.prompt).toContain('Lane: fast / fast');
    expect(run.edgeStates).toMatchObject({ 'cond->fast': 'taken', 'cond->slow': 'skipped', 'slow->report': 'skipped' });
  });

  it('creates tasks for human_task nodes and continues when the task is done', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('deploy', 'human_task', { title: 'Deploy {{task.title}}', instruction: 'To production', assignee: 'starter' }), n('end', 'end')],
      edges: [e('start', 'deploy'), e('deploy', 'end')],
    });
    const task = await tasks.createTask({ orgId, projectId, title: 'Reports module' }, { kind: 'user', id: owner.id });
    const r = await start(id, { taskId: task.id });
    let run = await waitFor(r.id, settled);
    expect(run.status).toBe('blocked');
    const created = [...tasks.tasks.values()].find((x) => x.title === 'Deploy Reports module')!;
    expect(created).toMatchObject({ projectId, assignee: { kind: 'user', id: owner.id }, links: [{ kind: 'workflow_run', runId: run.id }] });
    expect(created.description).toContain('To production');
    await tasks.updateTask(created.id, { status: 'in_progress' });
    await t.bus.idle();
    expect((await getRun(r.id)).status).toBe('blocked');
    await tasks.updateTask(created.id, { status: 'done' });
    await t.bus.idle();
    run = await waitFor(r.id, (x) => x.status === 'succeeded');
    expect(current(run)['deploy']!.output).toMatchObject({ taskId: created.id, taskStatus: 'done' });
  });

  it('human_task can be completed manually when no task module / project exists', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('check', 'human_task', { title: 'Check' }), n('end', 'end')],
      edges: [e('start', 'check'), e('check', 'end')],
    });
    const r = await start(id, {}, member.token);
    await waitFor(r.id, settled);
    expect(current(await getRun(r.id))['check']!.log).toContain('mark the step as done by hand');
    const other = await t.login('stranger@example.com', 'Stranger');
    const denied = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/steps/check/complete`, headers: t.bearer(other.token), payload: { comment: 'x' } });
    expect(denied.statusCode).toBe(403);
    const res = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/steps/check/complete`, headers: t.bearer(member.token), payload: { comment: 'Checked' } });
    expect(res.statusCode).toBe(200);
    const run = await waitFor(r.id, settled);
    expect(run.status).toBe('succeeded');
    expect(current(run)['check']!.output).toMatchObject({ completedBy: member.id, comment: 'Checked' });
  });

  it('only the author or an admin may change a definition or retry/override runs', async () => {
    const id = await createWorkflow({ nodes: [n('start', 'start'), n('end', 'end')], edges: [e('start', 'end')] });
    const put = (token: string) => t.app.inject({ method: 'PUT', url: `/api/workflows/${id}`, headers: t.bearer(token), payload: { name: 'Taken over' } });
    expect((await put(member.token)).statusCode).toBe(403);
    expect((await put(owner.token)).statusCode).toBe(200);
    const r = await start(id);
    await waitFor(r.id, settled);
    const retry = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/retry`, headers: t.bearer(member.token) });
    expect(retry.statusCode).toBe(403);
    const manual = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/steps/start/complete`, headers: t.bearer(member.token), payload: { output: 'x' } });
    expect(manual.statusCode).toBe(403);
  });

  it('runs app actions through the marketplace with templated params and retries', async () => {
    const id = await createWorkflow({
      nodes: [
        n('start', 'start'),
        n('comment', 'action', { action: 'github.comment', params: { repo: '{{context.repo}}', number: '{{context.number}}', body: 'Review: {{context.note}}' }, retries: 1 }),
        n('end', 'end'),
      ],
      edges: [e('start', 'comment'), e('comment', 'end')],
    });
    marketplace.failNext = 1;
    const r = await start(id, { context: { repo: 'acme/hive', number: 7, note: 'LGTM' } });
    const run = await waitFor(r.id, settled, 8000);
    expect(run.status).toBe('succeeded');
    const calls = marketplace.actions.filter((a) => a.action === 'github.comment');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ app: 'github', action: 'github.comment', input: { repo: 'acme/hive', number: 7, body: 'Review: LGTM', idempotencyKey: `${r.id}:comment:1` } });
    expect(calls[0]!.input['idempotencyKey']).toBe(`${r.id}:comment:1`);
    expect(current(run)['comment']!.output).toMatchObject({ ok: true });
    expect(current(run)['comment']!.log).toContain('Retrying the action');
  });

  it('fails on agent errors and can be retried', async () => {
    const flaky = agents.add(agentFixture(orgId, 'flaky'), (_o, call) => (call === 0 ? { error: 'Network unavailable' } : { result: 'it worked' }));
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('work', 'agent', { agentId: flaky.id, instruction: 'x' }, 'Work'), n('end', 'end')],
      edges: [e('start', 'work'), e('work', 'end')],
    });
    const r = await start(id);
    let run = await waitFor(r.id, settled);
    expect(run.status).toBe('failed');
    expect(run.error).toBe('Work: Network unavailable');
    expect(current(run)['work']).toMatchObject({ status: 'failed', error: 'Network unavailable' });
    const retry = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/retry`, headers: t.bearer(owner.token) });
    expect(retry.statusCode).toBe(200);
    run = await waitFor(r.id, settled);
    expect(run.status).toBe('succeeded');
    expect(current(run)['work']).toMatchObject({ status: 'succeeded', attempt: 2, output: expect.objectContaining({ result: 'it worked' }) });
  });

  it('PLQ-539: passes the step provider and model; the step output names what produced the result', async () => {
    const writer = agents.add(agentFixture(orgId, 'writer-539'), () => ({ result: 'code' }));
    const checker = agents.add(agentFixture(orgId, 'checker-539'), () => ({ result: 'ok' }));
    const id = await createWorkflow({
      nodes: [
        n('start', 'start'),
        n('write', 'agent', { agentId: writer.id, instruction: 'x' }, 'Write'),
        n('check', 'agent', { agentId: checker.id, instruction: 'y', provider: 'codex', model: 'gpt-6.2-sol' }, 'Check'),
        n('end', 'end'),
      ],
      edges: [e('start', 'write'), e('write', 'check'), e('check', 'end')],
    });
    const run = await waitFor((await start(id)).id, settled);
    expect(run.status).toBe('succeeded');
    expect(agents.callsFor('writer-539').at(-1)!.options).not.toHaveProperty('provider');
    expect(agents.callsFor('checker-539').at(-1)!.options).toMatchObject({ provider: 'codex', model: 'gpt-6.2-sol' });
    expect(current(run)['write']!.output).toMatchObject({ provider: 'fake', model: 'test', agentRunId: expect.any(String) });
    expect(current(run)['check']!.output).toMatchObject({ provider: 'codex', model: 'gpt-6.2-sol', agentRunId: expect.any(String) });
  });

  it('PLQ-540: a review step passes its reviewer rule and the models that wrote the code', async () => {
    const coder = agents.add(agentFixture(orgId, 'coder-540'), () => ({ result: 'code' }));
    const planner = agents.add(agentFixture(orgId, 'planner-540'), () => ({ result: 'plan' }));
    const reviewer = agents.add(agentFixture(orgId, 'reviewer-540'), () => ({ result: 'ok' }));
    const plain = agents.add(agentFixture(orgId, 'plain-540'), () => ({ result: 'ok' }));
    const id = await createWorkflow({
      nodes: [
        n('start', 'start'),
        n('plan', 'agent', { agentId: planner.id, instruction: 'p', workspace: 'none' }, 'Plan'),
        n('code', 'agent', { agentId: coder.id, instruction: 'c', workspace: 'task_worktree', provider: 'codex', model: 'gpt-6.2-sol' }, 'Code'),
        n('review', 'agent', { agentId: reviewer.id, instruction: 'r', workspace: 'none', reviewers: [{ kind: 'different_from_author' }] }, 'Review'),
        n('again', 'agent', { agentId: plain.id, instruction: 'r', reviewers: [] }, 'No reviewer'),
        n('end', 'end'),
      ],
      edges: [e('start', 'plan'), e('plan', 'code'), e('code', 'review'), e('review', 'again'), e('again', 'end')],
    });
    const run = await waitFor((await start(id)).id, settled);
    expect(run.status).toBe('succeeded');
    const review = agents.callsFor('reviewer-540').at(-1)!.options;
    expect(review.reviewer).toEqual({ kind: 'different_from_author' });
    expect(review.context?.authorModels).toEqual([{ provider: 'codex', model: 'gpt-6.2-sol' }]);
    const off = agents.callsFor('plain-540').at(-1)!.options;
    expect(off.reviewer).toBeNull();
    expect(off.context).not.toHaveProperty('authorModels');
    expect(agents.callsFor('coder-540').at(-1)!.options).not.toHaveProperty('reviewer');
  });

  describe('PLQ-541: several reviewers', () => {
    const review = (findings: unknown[], extra: Record<string, unknown> = {}) => ({
      result: `Review\n\n\`\`\`json\n${JSON.stringify({ verdict: 'approve', blockers: 0, majors: 0, securityRisk: false, findings, ...extra })}\n\`\`\``,
    });
    const sqlFinding = { severity: 'major', file: 'src/db.ts', lineStart: 10, lineEnd: 12, title: 'SQL injection in user query', body: 'b', suggestion: 'use params' };
    const graphWith = (agentId: string, reviewers: unknown[]) => ({
      nodes: [
        n('start', 'start'),
        n('code', 'agent', { agentSlug: 'coder-541', instruction: 'c', workspace: 'task_worktree' }, 'Code'),
        n('review', 'agent', { agentId, instruction: 'review it', reviewers: reviewers as never, artifact: { name: 'review' } }, 'Review'),
        n('end', 'end'),
      ],
      edges: [e('start', 'code'), e('code', 'review'), e('review', 'end')],
    });
    beforeAll(() => {
      agents.add({ ...agentFixture(orgId, 'coder-541'), provider: 'claude', model: 'sonnet' }, () => ({ result: 'code' }));
    });

    it('runs one reviewer per spec on different models, merges and ranks the findings', async () => {
      const reviewer = agents.add(agentFixture(orgId, 'multi-541'), (o) => {
        if (o.reviewer?.kind === 'model') return review([{ ...sqlFinding, lineStart: 11, title: 'User query is open to SQL injection', severity: 'blocker' }], { securityRisk: true });
        return review([sqlFinding, { severity: 'nit', file: 'src/ui.ts', lineStart: 3, title: 'Typo in label', body: '' }]);
      });
      const id = await createWorkflow(graphWith(reviewer.id, [{ kind: 'different_from_author' }, { kind: 'model', provider: 'codex', model: 'gpt-6.2-sol' }]));
      const run = await waitFor((await start(id)).id, settled);
      expect(run.status).toBe('succeeded');
      const calls = agents.callsFor('multi-541');
      expect(calls).toHaveLength(2);
      expect(calls.map((c) => c.options.actingUserId)).toEqual([owner.id, owner.id]);
      expect(calls[0]!.options).toMatchObject({ reviewer: { kind: 'different_from_author' }, context: { authorModels: [{ provider: 'claude', model: 'sonnet' }] } });
      expect(calls[0]!.options.prompt).toMatch(/reviewer 1 of 2[\s\S]*Do NOT publish/);
      expect(calls[1]!.options.context?.otherReviewers).toEqual([{ provider: 'codex', model: 'codex-m' }]);
      const out = current(run)['review']!.output as Record<string, unknown>;
      expect(out).toMatchObject({ verdict: 'request_changes', securityRisk: true, blockers: 1, majors: 0, judge: 'not_needed' });
      const findings = out['findings'] as { severity: string; title: string; models: number; lineStart: number; lineEnd: number }[];
      expect(findings.map((f) => [f.severity, f.models])).toEqual([
        ['blocker', 2],
        ['nit', 1],
      ]);
      expect(findings[0]).toMatchObject({ lineStart: 10, lineEnd: 12 });
      expect(out['result']).toMatch(/## Code review by 2 models[\s\S]*Code written by: claude sonnet[\s\S]*\[blocker\]/);
      expect((out['reviewers'] as unknown[]).length).toBe(2);
    });

    it('asks the judge only for unclear pairs and falls back to the heuristic without it', async () => {
      const reviewer = agents.add(agentFixture(orgId, 'judge-541'), (o) =>
        review([{ severity: 'minor', file: 'src/a.ts', lineStart: 5, title: o.reviewer?.kind === 'model' ? 'Off by one in loop bound' : 'Iteration skips the last element', body: '' }]),
      );
      const id = await createWorkflow(graphWith(reviewer.id, [{ kind: 'different_from_author' }, { kind: 'model', provider: 'codex' }]));
      let run = await waitFor((await start(id)).id, settled);
      let out = current(run)['review']!.output as Record<string, unknown>;
      expect(out['judge']).toBe('unavailable');
      expect((out['findings'] as unknown[]).length).toBe(2);
      const asked: string[] = [];
      agents.quickJudge = async (input) => {
        asked.push(input.prompt);
        return { ok: true, text: '{"same": [true]}', model: 'haiku' };
      };
      try {
        run = await waitFor((await start(id)).id, settled);
      } finally {
        delete agents.quickJudge;
      }
      out = current(run)['review']!.output as Record<string, unknown>;
      expect(asked).toHaveLength(1);
      expect(out['judge']).toBe('used');
      expect((out['findings'] as { models: number }[]).map((f) => f.models)).toEqual([2]);
    });

    it('a blocked reviewer makes the step wait; "Skip this reviewer" goes on with the others', async () => {
      const reviewer = agents.add(agentFixture(orgId, 'blocked-541'), (o) => (o.reviewer?.kind === 'model' ? { error: 'The Codex account usage limit is used up' } : review([sqlFinding])));
      const id = await createWorkflow(graphWith(reviewer.id, [{ kind: 'different_from_author' }, { kind: 'model', provider: 'codex' }]));
      const r = await start(id);
      let run = await waitFor(r.id, (x) => x.status === 'blocked');
      expect(current(run)['review']).toMatchObject({
        status: 'blocked',
        output: expect.objectContaining({ payerBlocked: 'limit', blockedReviewers: [expect.objectContaining({ index: 1, provider: 'codex' })] }),
      });
      const skipUrl = `/api/workflows/runs/${r.id}/steps/review/skip-reviewer`;
      expect((await t.app.inject({ method: 'POST', url: skipUrl, headers: t.bearer(member.token), payload: { index: 1 } })).statusCode).toBe(403);
      expect((await t.app.inject({ method: 'POST', url: skipUrl, headers: t.bearer(owner.token), payload: { index: 0 } })).statusCode).toBe(409);
      const before = agents.callsFor('blocked-541').length;
      expect((await t.app.inject({ method: 'POST', url: skipUrl, headers: t.bearer(owner.token), payload: { index: 1 } })).statusCode).toBe(200);
      run = await waitFor(r.id, settled);
      expect(run.status).toBe('succeeded');
      expect(agents.callsFor('blocked-541').length).toBe(before);
      const out = current(run)['review']!.output as Record<string, unknown>;
      expect((out['reviewers'] as { status: string }[]).map((x) => x.status)).toEqual(['succeeded', 'skipped']);
      expect(out['result']).toMatch(/Skipped by a person: codex/);
    });

    it('a handoff runs only the blocked reviewer again, on the executor', async () => {
      const reviewer = agents.add(agentFixture(orgId, 'handoff-541'), (o) => (o.reviewer?.kind === 'model' && !o.executorUserId ? { error: 'The Codex account usage limit is used up' } : review([])));
      const id = await createWorkflow(graphWith(reviewer.id, [{ kind: 'different_from_author' }, { kind: 'model', provider: 'codex' }]));
      const r = await start(id);
      await waitFor(r.id, (x) => x.status === 'blocked');
      expect(agents.callsFor('handoff-541')).toHaveLength(2);
      await t.services.workflows.handoffStep!({ runId: r.id, nodeId: 'review', executorUserId: member.id, actingUserId: owner.id });
      const run = await waitFor(r.id, settled);
      expect(run.status).toBe('succeeded');
      const calls = agents.callsFor('handoff-541');
      expect(calls).toHaveLength(3);
      expect(calls[2]!.options).toMatchObject({ executorUserId: member.id, reviewer: { kind: 'model', provider: 'codex' } });
      expect(current(run)['review']!.output).toMatchObject({ verdict: 'approve' });
    });
  });

  describe('PLQ-865: built-in actions stay inside the organization of the run', () => {
    const actionWorkflow = (action: string, params: Record<string, unknown>) =>
      createWorkflow({
        nodes: [n('start', 'start'), n('act', 'action', { action, params: params as never }), n('end', 'end')],
        edges: [e('start', 'act'), e('act', 'end')],
      });

    it('hive.update_task leaves a task of another organization alone and still changes its own', async () => {
      const foreign = await tasks.createTask({ orgId: crypto.randomUUID(), projectId: crypto.randomUUID(), title: 'Theirs' }, { kind: 'system' });
      const own = await tasks.createTask({ orgId, projectId, title: 'Ours' }, { kind: 'system' });
      const id = await actionWorkflow('hive.update_task', { taskId: '{{context.target}}', title: 'Changed' });
      const refused = await waitFor((await start(id, { context: { target: foreign.id } }, member.token)).id, settled);
      expect(refused.status).toBe('failed');
      expect(current(refused)['act']!.error).toBe('Task not found');
      expect((await tasks.getTask(foreign.id))!.title).toBe('Theirs');
      expect((await waitFor((await start(id, { context: { target: own.id } })).id, settled)).status).toBe('succeeded');
      expect((await tasks.getTask(own.id))!.title).toBe('Changed');
    });

    it('hive.notify reaches only members of the organization', async () => {
      const stranger = crypto.randomUUID();
      const audiences: unknown[] = [];
      const off = t.bus.on('notification', (_payload, meta) => void audiences.push(meta.audience));
      const run = await waitFor((await start(await actionWorkflow('hive.notify', { userIds: [stranger, member.id], title: 'Hi' }))).id, settled);
      off();
      expect(current(run)['act']!.output).toEqual({ notified: [member.id] });
      expect(audiences).toEqual([{ users: [member.id] }]);
      const starter = await waitFor((await start(await actionWorkflow('hive.notify', { userIds: 'starter' }), {}, member.token)).id, settled);
      expect(current(starter)['act']!.output).toEqual({ notified: [member.id] });
    });

    it('hive.post_message without a person to act for posts only to a public channel', async () => {
      const channel = (kind: 'public' | 'private') => {
        const id = crypto.randomUUID();
        chat.channels.set(id, { id, orgId, projectId: null, kind, name: kind, topic: '', createdBy: owner.id, createdAt: new Date().toISOString(), archivedAt: null });
        return id;
      };
      const post = async (channelId: Id) => {
        const id = await actionWorkflow('hive.post_message', { channelId, body: 'Hello' });
        await t.db`UPDATE workflows SET created_by = NULL WHERE id = ${id}`;
        const run = await t.services.workflows.startRun({ workflowId: id, orgId, startedBy: { kind: 'system' } });
        return (await waitFor(run.id, settled)).status;
      };
      const hidden = channel('private');
      expect(await post(hidden)).toBe('failed');
      expect(chat.messages.some((m) => m.channelId === hidden)).toBe(false);
      const open = channel('public');
      expect(await post(open)).toBe('succeeded');
      expect(chat.messages.some((m) => m.channelId === open)).toBe(true);
    });
  });

  it('PLQ-870: "matches" on an edge works; a pattern that never ends takes the else edge and says why', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('hit', 'end'), n('miss', 'end')],
      edges: [e('start', 'hit', 'context.text matches context.pattern'), e('start', 'miss', 'else')],
    });
    const hit = await waitFor((await start(id, { context: { text: 'Release 2.0', pattern: '^release \\d' } })).id, settled);
    expect(statuses(hit)).toMatchObject({ hit: 'succeeded' });
    const slow = await waitFor((await start(id, { context: { text: `${'a'.repeat(60)}!`, pattern: '^(a+)+$' } })).id, settled);
    expect(statuses(slow)).toMatchObject({ miss: 'succeeded' });
    expect(current(slow)['start']!.log).toMatch(/took too long/);
  });

  it('PLQ-540 / PLQ-541: up to 3 reviewers per step and an existing author step', () => {
    const base = (config: Record<string, unknown>) => ({
      nodes: [n('start', 'start'), n('review', 'agent', { agentSlug: 'x', instruction: 'y', ...config }, 'Review'), n('end', 'end')],
      edges: [e('start', 'review'), e('review', 'end')],
    });
    const errors = (config: Record<string, unknown>) => validateGraph(normalizeGraph(base(config))).filter((i) => i.level === 'error');
    expect(errors({ reviewers: [{ kind: 'different_from_author' }], authorStep: 'start' })).toEqual([]);
    expect(errors({ reviewers: [{ kind: 'different_from_author' }, { kind: 'model', provider: 'codex' }] })).toEqual([]);
    expect(errors({ reviewers: new Array(4).fill({ kind: 'different_from_author' }) })).toHaveLength(1);
    expect(errors({ reviewers: [{ kind: 'nope' }] })).toHaveLength(1);
    expect(errors({ authorStep: 'missing' })).toHaveLength(1);
  });

  it('ignores the step runner (D65); a step blocked on the payer waits and runs on the executor after a handoff', async () => {
    const limited = agents.add(agentFixture(orgId, 'limited'), (_o, call) => (call === 0 ? { error: 'The Claude account usage limit is used up' } : { result: 'done' }));
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('work', 'agent', { agentId: limited.id, instruction: 'x', runner: 'my-device', retries: 2 }, 'Work'), n('end', 'end')],
      edges: [e('start', 'work'), e('work', 'end')],
    });
    const r = await start(id);
    let run = await waitFor(r.id, (x) => x.status === 'blocked');
    expect(current(run)['work']).toMatchObject({ status: 'blocked', output: expect.objectContaining({ payerBlocked: 'limit', payerId: owner.id }) });
    expect(agents.callsFor('limited')).toHaveLength(1);
    expect(agents.callsFor('limited')[0]!.options.runnerTarget).toBeUndefined();
    await t.services.workflows.handoffStep!({ runId: r.id, nodeId: 'work', executorUserId: member.id, runnerTarget: 'server', maxTurns: 4, actingUserId: owner.id });
    run = await waitFor(r.id, settled);
    expect(run.status).toBe('succeeded');
    expect(agents.callsFor('limited')[1]!.options).toMatchObject({ executorUserId: member.id, runnerTarget: 'server', maxTurns: 4, actingUserId: owner.id });
    await expect(t.services.workflows.handoffStep!({ runId: r.id, nodeId: 'start', executorUserId: member.id, actingUserId: owner.id })).rejects.toThrow(/does not wait/);
  });

  it('PLQ-859: nobody becomes the executor and payer of a step through the run context (D9)', async () => {
    const agent = agents.add(agentFixture(orgId, 'own-limit'), () => ({ result: 'done' }));
    const stepExecutors = { work: { executorUserId: owner.id, runnerTarget: 'server' } };
    const graph = (values: Record<string, unknown>): WorkflowGraph => ({
      nodes: [
        n('start', 'start'),
        n('set', 'action', { action: 'hive.set', params: { values: values as never } }),
        n('work', 'agent', { agentId: agent.id, instruction: 'x' }, 'Work'),
        n('end', 'end'),
      ],
      edges: [e('start', 'set'), e('set', 'work'), e('work', 'end')],
    });
    const fromBody = await start(await createWorkflow(graph({ lane: 'a' })), { context: { stepExecutors, lane: 'x' } }, member.token);
    const fromSet = await start(
      await createWorkflow(graph({ lane: 'b', stepExecutors, ciTarget: { repo: 'acme/app', ref: 'green' }, task: { title: 'x' }, project: { name: 'x' } })),
      {},
      member.token,
    );
    for (const [r, lane] of [
      [fromBody, 'a'],
      [fromSet, 'b'],
    ] as const) {
      const run = await waitFor(r.id, settled);
      expect(run.status).toBe('succeeded');
      expect(run.context).toEqual({ lane });
    }
    expect(current(await getRun(fromSet.id))['set']!.output).toEqual({ values: { lane: 'b' } });
    const calls = agents.callsFor('own-limit');
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.options.actingUserId).toBe(member.id);
      expect(call.options.executorUserId).toBeUndefined();
      expect(call.options.runnerTarget).toBeUndefined();
    }
  });

  it.each([
    { provider: 'claude', label: 'Claude' },
    { provider: 'codex', label: 'Codex' },
  ])('PLQ-819: a $provider step blocked on the payer names the $label limit in its log', async ({ provider, label }) => {
    const slug = `blocked-${provider}`;
    const agent = agents.add({ ...agentFixture(orgId, slug), provider }, () => ({ error: `Your limit for ${label} is used up` }));
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('work', 'agent', { agentId: agent.id, instruction: 'x' }, 'Work'), n('end', 'end')],
      edges: [e('start', 'work'), e('work', 'end')],
    });
    const r = await start(id);
    const run = await waitFor(r.id, (x) => x.status === 'blocked');
    expect(current(run)['work']!.log).toContain(`The step waits: the ${label} limit is used up`);
  });

  it('PLQ-414, PLQ-717: event / schedule starts act on (and pay from) the workflow author, never the org owner; the run shows who pays', async () => {
    agents.add(agentFixture(orgId, 'author-pays'), () => ({ result: 'ok' }));
    const graph = { nodes: [n('start', 'start'), n('work', 'agent', { agentSlug: 'author-pays', instruction: 'x' }, 'Work'), n('end', 'end')], edges: [e('start', 'work'), e('work', 'end')] };
    const created = await t.app.inject({ method: 'POST', url: '/api/workflows', headers: t.bearer(member.token), payload: { name: 'The author pays', graph } });
    expect(created.statusCode, created.body).toBe(201);
    const workflowId = (created.json() as { workflow: { id: Id } }).workflow.id;

    const byEvent = await t.services.workflows.startRun({ workflowId, orgId, startedBy: { kind: 'system' }, context: {} });
    const eventRun = await waitFor(byEvent.id, settled);
    expect(eventRun.status).toBe('succeeded');
    expect(agents.callsFor('author-pays').at(-1)!.options.actingUserId).toBe(member.id);
    expect(eventRun.payer).toEqual({ userId: member.id, rule: 'workflow' });
    const eventDetail = await t.app.inject({ method: 'GET', url: `/api/workflows/runs/${byEvent.id}`, headers: t.bearer(member.token) });
    expect(eventDetail.statusCode, eventDetail.body).toBe(200);
    expect(workflowRunResponseSchema.parse(eventDetail.json()).run.payer).toEqual({ userId: member.id, rule: 'workflow' });

    const bySchedule = await t.services.workflows.startRun({
      workflowId,
      orgId,
      startedBy: { kind: 'user', id: owner.id },
      provenance: { kind: 'schedule', sourceId: 'automation-1', onBehalfOfOwner: true },
      context: {},
    });
    const run = await waitFor(bySchedule.id, settled);
    expect(run.status).toBe('succeeded');
    expect(run.provenance?.onBehalfOfOwner).toBe(false);
    expect(agents.callsFor('author-pays').at(-1)!.options).toMatchObject({ actingUserId: member.id, runnerTarget: `device:${memberDevice}` });
    expect(run.payer).toEqual({ userId: member.id, rule: 'workflow' });

    const manual = await waitFor((await start(workflowId)).id, settled);
    expect(agents.callsFor('author-pays').at(-1)!.options.actingUserId).toBe(owner.id);
    expect(manual.payer).toEqual({ userId: owner.id, rule: 'workflow' });
  });

  it('rejects an invalid step runner', () => {
    const issues = validateGraph(
      normalizeGraph({ nodes: [n('start', 'start'), n('a', 'agent', { agentSlug: 'x', instruction: 'y', runner: 'somewhere' }), n('end', 'end')], edges: [e('start', 'a'), e('a', 'end')] }),
    );
    expect(issues.some((i) => i.level === 'error' && /runner/.test(i.message))).toBe(true);
  });

  it('a failed agent step can be completed by hand (artifact saved) and the run continues to the gate', async () => {
    const broken = agents.agents.find((a) => a.slug === 'broken')!;
    const id = await createWorkflow({
      nodes: [
        n('start', 'start'),
        n('prd', 'agent', { agentId: broken.id, instruction: 'PRD', artifact: { key: 'prd', type: 'prd', title: 'PRD: {{task.title}}' } }, 'Requirements'),
        n('gate', 'approval', { approvers: [owner.id], criteria: 'ok', requiredArtifacts: ['prd'] }),
        n('end', 'end'),
      ],
      edges: [e('start', 'prd'), e('prd', 'gate'), e('gate', 'end')],
    });
    const task = await tasks.createTask({ orgId, projectId, title: 'Login' }, { kind: 'user', id: owner.id });
    const r = await start(id, { taskId: task.id });
    let run = await waitFor(r.id, settled);
    expect(run.status).toBe('failed');
    const url = `/api/workflows/runs/${r.id}/steps/prd/complete`;
    expect((await t.app.inject({ method: 'POST', url, headers: t.bearer(owner.token), payload: { output: '  ' } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/steps/gate/complete`, headers: t.bearer(owner.token), payload: { output: 'x' } })).statusCode).toBe(404);
    const res = await t.app.inject({ method: 'POST', url, headers: t.bearer(owner.token), payload: { output: '# PRD\n\nRequirement A\n\n```json\n{"passed": true}\n```', comment: 'by hand' } });
    expect(res.statusCode, res.body).toBe(200);
    run = await waitFor(r.id, settled);
    expect(run.status).toBe('blocked');
    expect(current(run)['prd']).toMatchObject({ status: 'succeeded', attempt: 2, output: expect.objectContaining({ manual: true, passed: true, comment: 'by hand', completedBy: owner.id }) });
    expect(statuses(run)['gate']).toBe('blocked');
    const ok = await decide(run.id, 'gate', 'approve');
    expect(ok.statusCode, ok.body).toBe(200);
    expect((ok.json() as { artifacts: { name: string; title: string }[] }).artifacts).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'prd', title: 'PRD: Login' })]));
    expect((await waitFor(r.id, settled)).status).toBe('succeeded');
    expect((await t.app.inject({ method: 'POST', url, headers: t.bearer(owner.token), payload: { output: 'x' } })).statusCode).toBe(409);
  });

  it('end nodes can finish a run as failed', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('stop', 'end', { outcome: 'failed', message: 'No input data' })],
      edges: [e('start', 'stop')],
    });
    const run = await waitFor((await start(id)).id, settled);
    expect(run).toMatchObject({ status: 'failed', error: 'No input data' });
  });

  it('cancels a run with a running agent', async () => {
    const sleepy = agents.add(agentFixture(orgId, 'sleepy'), () => ({ hang: true }));
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('work', 'agent', { agentId: sleepy.id, instruction: 'x' }), n('end', 'end')],
      edges: [e('start', 'work'), e('work', 'end')],
    });
    const r = await start(id);
    await waitFor(r.id, (x) => current(x)['work']?.status === 'running');
    const cancelledBefore = agents.cancelled.length;
    expect((await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/cancel`, headers: t.bearer(member.token) })).statusCode).toBe(403);
    const res = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${r.id}/cancel`, headers: t.bearer(owner.token), payload: { reason: 'Change of plans' } });
    expect(res.statusCode).toBe(200);
    const run = await waitFor(r.id, settled);
    expect(run.status).toBe('cancelled');
    expect(current(run)['work']).toMatchObject({ status: 'failed', error: 'Change of plans' });
    expect(agents.cancelled.length).toBe(cancelledBefore + 1);
  });

  it('stops endless loops after maxIterations', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('work', 'action', { action: 'hive.set', params: { values: { x: 1 } } }), n('check', 'condition', { expression: 'false', maxIterations: 3 }), n('end', 'end')],
      edges: [e('start', 'work'), e('work', 'check'), e('check', 'end', 'true'), e('check', 'work', 'false')],
    });
    const run = await waitFor((await start(id)).id, settled);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/repeat limit/);
    expect(current(run)['work']!.attempt).toBe(3);
  });

  it('keeps a ceiling on the repeat limit the author sets', async () => {
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('check', 'condition', { expression: 'false', maxIterations: 1_000_000 }), n('end', 'end')],
      edges: [e('start', 'check'), e('check', 'end', 'true'), e('check', 'check', 'false')],
    });
    const run = await waitFor((await start(id)).id, settled);
    expect(run.error).toContain(`(${MAX_ITERATIONS_CEILING})`);
  });

  it('only org members can read runs; topic authorizer checks org membership', async () => {
    const id = await createWorkflow({ nodes: [n('start', 'start'), n('end', 'end')], edges: [e('start', 'end')] });
    const r = await start(id);
    const res = await t.app.inject({ method: 'GET', url: `/api/workflows/runs/${r.id}`, headers: t.bearer(member.token) });
    expect(res.statusCode).toBe(200);
    const list = (await t.app.inject({ method: 'GET', url: `/api/workflows/runs?workflowId=${id}`, headers: t.bearer(owner.token) })).json() as { runs: { id: Id }[] };
    expect(list.runs.map((x) => x.id)).toContain(r.id);
    expect((await t.app.inject({ method: 'GET', url: `/api/workflows/runs/${crypto.randomUUID()}`, headers: t.bearer(owner.token) })).statusCode).toBe(404);
  });
});

describe('marketplace', () => {
  it('imports installed catalog workflows as versioned definitions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hive-wf-'));
    const graph = {
      nodes: [
        { id: 's', type: 'start', data: { label: 'Start' } },
        { id: 'e', type: 'end', data: { label: 'End' } },
      ],
      edges: [{ source: 's', target: 'e' }],
    };
    await writeFile(join(dir, 'workflow.json'), JSON.stringify(graph));
    const now = new Date().toISOString();
    const installation = {
      id: crypto.randomUUID(),
      orgId,
      kind: 'workflow' as const,
      slug: 'pr-review',
      version: '1.0.0',
      enabled: true,
      settings: {},
      installedBy: owner.id,
      installedAt: now,
      updatedAt: now,
    };
    marketplace.items.set('workflow:pr-review', { installation, manifest: { name: 'Code review PR', description: 'Description', workflow: { entry: 'workflow.json' } }, dir });
    await t.bus.emit('marketplace.installed', { installation });
    await t.bus.idle();
    const def = await t.services.workflows.getDefinitionBySlug(orgId, 'pr-review');
    expect(def).toMatchObject({ name: 'Code review PR', source: 'marketplace', version: 1 });
    expect(def!.graph.nodes.map((x) => x.kind)).toEqual(['start', 'end']);
    graph.nodes.splice(1, 0, { id: 'a', type: 'action', data: { label: 'Action', action: 'hive.set' } } as never);
    graph.edges = [
      { source: 's', target: 'a' },
      { source: 'a', target: 'e' },
    ];
    await writeFile(join(dir, 'workflow.json'), JSON.stringify(graph));
    const updated = { ...installation, version: '1.1.0' };
    marketplace.items.set('workflow:pr-review', { installation: updated, manifest: { name: 'Code review PR' }, dir });
    await t.bus.emit('marketplace.updated', { installation: updated, fromVersion: '1.0.0', updatedBy: updated.installedBy });
    await t.bus.idle();
    expect(await t.services.workflows.getDefinitionBySlug(orgId, 'pr-review')).toMatchObject({ version: 2 });
    await t.bus.emit('marketplace.uninstalled', { orgId, kind: 'workflow', slug: 'pr-review' });
    await t.bus.idle();
    expect((await t.services.workflows.getDefinitionBySlug(orgId, 'pr-review')) as unknown).toMatchObject({ archivedAt: expect.any(String) });
    await rm(dir, { recursive: true, force: true });
  });
});

const CATALOG_PR = join(import.meta.dirname, '../../../../../catalog/workflows/code-review-pr/0.1.0/workflow.json');

describe('catalog workflows', () => {
  it.skipIf(!existsSync(CATALOG_PR))('runs the catalog "Code review PR" workflow end to end', async () => {
    const raw = JSON.parse(await readFile(CATALOG_PR, 'utf8')) as unknown;
    const graph = normalizeGraph(raw);
    expect(validateGraph(graph).filter((i) => i.level === 'error')).toEqual([]);
    let risky = true;
    agents.add(agentFixture(orgId, 'code-reviewer', 'Code Reviewer'), () => ({
      result: `## Review\nLooks good.\n\n\`\`\`json\n{"verdict": "approve", "securityRisk": ${risky}}\n\`\`\``,
    }));
    const id = await createWorkflow(graph, 'Code review PR');
    const bad = await t.app.inject({ method: 'POST', url: `/api/workflows/${id}/runs`, headers: t.bearer(owner.token), payload: { context: { repo: 'acme/hive' } } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/Missing required inputs: PR number/);

    const before = marketplace.actions.length;
    const r = await start(id, { context: { repo: 'acme/hive', prNumber: 12, prUrl: 'https://github.com/acme/hive/pull/12' } });
    let run = await waitFor(r.id, settled);
    expect(run.status).toBe('blocked');
    expect(current(run)['review']!.output).toMatchObject({ verdict: 'approve', securityRisk: true });
    expect(agents.callsFor('code-reviewer').at(-1)!.options.prompt).toContain('#12 in acme/hive');
    expect((await decide(r.id, 'security_gate', 'approve')).statusCode).toBe(200);
    run = await waitFor(r.id, settled);
    expect(run.status).toBe('succeeded');
    const call = marketplace.actions.slice(before).find((a) => a.action === 'github.comment')!;
    expect(call.input).toMatchObject({ repo: 'acme/hive', number: 12 });
    expect(String(call.input['body'])).toContain('## Review');
    expect(statuses(run)).toMatchObject({ end: 'succeeded', end_rejected: 'skipped' });

    risky = false;
    const r2 = await start(id, { context: { repo: 'acme/hive', prNumber: 13 } });
    run = await waitFor(r2.id, settled);
    expect(run.status).toBe('succeeded');
    expect(statuses(run)).toMatchObject({ security_gate: 'skipped', comment: 'succeeded' });

    risky = true;
    const r3 = await start(id, { context: { repo: 'acme/hive', prNumber: 14 } });
    await waitFor(r3.id, settled);
    expect((await decide(r3.id, 'security_gate', 'reject', 'False alarm? No, hold it')).statusCode).toBe(200);
    run = await waitFor(r3.id, settled);
    expect(run.status).toBe('cancelled');
    expect(statuses(run)).toMatchObject({ comment: 'skipped', end_rejected: 'succeeded' });
  });
});

describe('durability', () => {
  it('recovers interrupted steps after a restart', async () => {
    const internals = workflowsInternals.get(t.services)!;
    let mode: 'hang' | 'ok' = 'hang';
    const recoverable = agents.add(agentFixture(orgId, 'recoverable'), () => (mode === 'hang' ? { hang: true } : { result: 'after the restart' }));
    const id = await createWorkflow({
      nodes: [n('start', 'start'), n('work', 'agent', { agentId: recoverable.id, instruction: 'x' }), n('gate', 'approval', { approvers: 'starter', criteria: 'ok' }), n('end', 'end')],
      edges: [e('start', 'work'), e('work', 'gate'), e('gate', 'end')],
    });

    const r1 = await start(id);
    await waitFor(r1.id, (x) => current(x)['work']?.status === 'running');
    const agentRunId = agents.calls.at(-1)!.runId;
    const agentRun = agents.runs.get(agentRunId)!;
    Object.assign(agentRun, { status: 'succeeded', result: 'done offline' });

    const fresh = new WorkflowEngine(internals.ctx);
    const r2 = await start(id);
    await waitFor(r2.id, (x) => current(x)['work']?.status === 'running');
    agents.runs.get(agents.calls.at(-1)!.runId)!.status = 'failed';
    mode = 'ok';
    const resumed = await fresh.recover();
    expect(resumed).toBeGreaterThanOrEqual(2);
    await fresh.idle();

    const run1 = await waitFor(r1.id, settled);
    expect(run1.status).toBe('blocked');
    expect(current(run1)['work']).toMatchObject({ status: 'succeeded', attempt: 1, output: expect.objectContaining({ result: 'done offline' }) });

    const run2 = await waitFor(r2.id, settled);
    expect(run2.status).toBe('blocked');
    const work = run2.steps.filter((s) => s.nodeId === 'work').sort((a, b) => a.attempt - b.attempt);
    expect(work.map((s) => [s.attempt, s.status])).toEqual([
      [1, 'failed'],
      [2, 'succeeded'],
    ]);
    expect(work[0]!.error).toBe('Stopped by a server restart');
    expect(work[1]!.output).toMatchObject({ result: 'after the restart' });

    await fresh.approveGate({ runId: r2.id, nodeId: 'gate', decision: 'approve', actingUserId: owner.id });
    await fresh.idle();
    expect((await getRun(r2.id)).status).toBe('succeeded');
  });
});

describe('remote A2A agents in agent steps', () => {
  const remote = {
    id: '00000000-0000-4000-8000-0000000000a2',
    slug: 'translator',
    name: 'Translator',
  };
  const sent: { text: string; actingUserId: string; context: unknown }[] = [];
  let reply: { state: 'completed' | 'input-required' | 'failed'; output: string | null; error?: string | null } = { state: 'completed', output: 'Hello world' };

  beforeAll(() => {
    const remoteAgent = (o: string) => ({
      ...remote,
      orgId: o,
      cardUrl: 'https://peer.example/.well-known/agent-card.json',
      card: null,
      auth: { kind: 'none' },
      enabled: true,
      status: 'ok',
      statusMessage: null,
      createdBy: owner.id,
      createdAt: '',
      updatedAt: '',
      lastCheckedAt: null,
    });
    t.services.provide('a2a', {
      listRemoteAgents: async (o: Id) => [remoteAgent(o)],
      getRemoteAgent: async (id: Id) => (id === remote.id ? remoteAgent(orgId) : null),
      getRemoteAgentBySlug: async (o: Id, slug: string) => (slug === remote.slug ? remoteAgent(o) : null),
      mentionables: async () => [{ id: remote.id, slug: remote.slug, name: remote.name, description: 'translations' }],
      agentTools: () => [],
      cancel: async () => {
        throw new Error('unused');
      },
      send: async (input: { text: string; actingUserId: string; context?: unknown; onUpdate?: (u: { state: string; text?: string }) => void }) => {
        sent.push({ text: input.text, actingUserId: input.actingUserId, context: input.context });
        input.onUpdate?.({ state: 'working', text: 'Translating…' });
        return {
          id: `task-${sent.length}`,
          remoteAgentId: remote.id,
          orgId,
          actingUserId: input.actingUserId,
          taskId: 'r1',
          contextId: 'ctx-1',
          state: reply.state,
          input: input.text,
          output: reply.output,
          artifacts: [],
          error: reply.error ?? null,
          context: {},
          createdAt: '',
          updatedAt: '',
        };
      },
    } as never);
  });

  it('lists remote agents in the editor catalog', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/workflows/catalog', headers: t.bearer(owner.token) });
    expect((res.json() as { remoteAgents: { slug: string }[] }).remoteAgents).toEqual([{ id: remote.id, slug: 'translator', name: 'Translator', description: 'translations' }]);
  });

  it('a remote agent step completes with the peer answer as output', async () => {
    reply = { state: 'completed', output: 'Hello world\n\n```json\n{"lang":"en"}\n```' };
    const id = await createWorkflow(
      { nodes: [n('start', 'start'), n('tr', 'agent', { remoteAgent: 'translator', instruction: 'Translate: Hello world' }), n('end', 'end')], edges: [e('start', 'tr'), e('tr', 'end')] },
      'A2A step',
    );
    const r = await start(id);
    const run = await waitFor(r.id, settled);
    expect(run.status).toBe('succeeded');
    expect(current(run)['tr']).toMatchObject({ status: 'succeeded', output: { remoteAgentId: remote.id, remoteAgentName: 'Translator', state: 'completed', lang: 'en', contextId: 'ctx-1' } });
    expect(current(run)['tr']!.log).toContain('Translating');
    expect(sent.at(-1)).toMatchObject({ actingUserId: owner.id, context: { workflowRunId: r.id, workflowNodeId: 'tr' } });
    expect(sent.at(-1)!.text).toContain('Translate: Hello world');
  });

  it('input-required sends the step to manual review, failures fail it', async () => {
    reply = { state: 'input-required', output: 'Into which language?' };
    const id = await createWorkflow(
      { nodes: [n('start', 'start'), n('tr', 'agent', { remoteAgentId: remote.id, instruction: 'Translate' }), n('end', 'end')], edges: [e('start', 'tr'), e('tr', 'end')] },
      'A2A question',
    );
    const r = await start(id);
    const run = await waitFor(r.id, (x) => current(x)['tr']?.status === 'needs_review');
    expect(run.status).toBe('blocked');
    reply = { state: 'failed', output: null, error: 'The peer is down' };
    const id2 = await createWorkflow(
      { nodes: [n('start', 'start'), n('tr', 'agent', { remoteAgent: 'translator', instruction: 'x' }), n('end', 'end')], edges: [e('start', 'tr'), e('tr', 'end')] },
      'A2A error',
    );
    const r2 = await start(id2);
    const run2 = await waitFor(r2.id, settled);
    expect(run2.status).toBe('failed');
    expect(current(run2)['tr']!.error).toBe('The peer is down');
    const id3 = await createWorkflow(
      { nodes: [n('start', 'start'), n('tr', 'agent', { remoteAgent: 'missing', instruction: 'x' }), n('end', 'end')], edges: [e('start', 'tr'), e('tr', 'end')] },
      'A2A missing',
    );
    const run3 = await waitFor((await start(id3)).id, settled);
    expect(current(run3)['tr']!.error).toContain('Remote agent not found');
  });
});
