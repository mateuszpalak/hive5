import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentsService, ChatService, Id, TasksService, WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeKind, WorkflowRun } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { workflowsDashboard } from './dashboard.ts';
import { workflowsInternals } from './index.ts';
import { FakeAgents, FakeChat, FakeTasks } from './test-fakes.ts';
import type { WorkflowRunView } from './types.ts';

/**
 * PLQ-608 (D66, PLQ-604 c1): every member sees that a workflow run exists and its status; the run
 * page (context, step outputs, artifacts) and the live topic `workflow.run:<id>` only its
 * participants: the starter, the workflow's author, people with a gate role and step executors.
 * Admins see status and error, never the content (d1). Real database, fake tasks / agents.
 */

let t: TestApp;
type U = { token: string; id: Id };
let admin: U; // org owner, takes no part
let author: U;
let starter: U;
let approver: U;
let assignee: U;
let outsider: U;
let orgId: Id;
let projectId: Id;
let tasks: FakeTasks;

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target });
const engine = () => workflowsInternals.get(t.services)!.engine;

async function createWorkflow(graph: WorkflowGraph): Promise<Id> {
  const res = await t.app.inject({ method: 'POST', url: '/api/workflows', headers: t.bearer(author.token), payload: { name: 'Private flow', graph, projectId } });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { workflow: { id: Id } }).workflow.id;
}

async function waitFor(runId: Id, pred: (r: WorkflowRun) => boolean): Promise<WorkflowRunView> {
  const deadline = Date.now() + 5000;
  for (;;) {
    await engine().idle();
    const run = (await t.services.workflows.getRun(runId)) as WorkflowRunView;
    if (pred(run)) return run;
    if (Date.now() > deadline) throw new Error(`timeout; run status ${run.status}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

interface Detail {
  run: WorkflowRunView;
  approvals: unknown[];
  artifacts: unknown[];
  restricted?: boolean;
}

async function detail(runId: Id, u: U): Promise<Detail> {
  const res = await t.app.inject({ method: 'GET', url: `/api/workflows/runs/${runId}`, headers: t.bearer(u.token) });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Detail;
}

async function listed(runId: Id, u: U): Promise<WorkflowRunView | undefined> {
  const res = await t.app.inject({ method: 'GET', url: `/api/workflows/runs?projectId=${projectId}`, headers: t.bearer(u.token) });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { runs: WorkflowRunView[] }).runs.find((r) => r.id === runId);
}

const canSubscribe = (u: U, runId: Id) => t.bus.authorizeTopic(u.id, `workflow.run:${runId}`);

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
  tasks = new FakeTasks(t.bus);
  t.services.provide('agents', new FakeAgents() as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  t.services.provide('tasks', tasks as unknown as TasksService);
  const login = async (email: string, name: string): Promise<U> => {
    const r = await t.login(email, name);
    return { token: r.token, id: r.user.id };
  };
  admin = await login('owner@example.com', 'Olga');
  author = await login('author@example.com', 'Ada');
  starter = await login('starter@example.com', 'Stan');
  approver = await login('approver@example.com', 'Ania');
  assignee = await login('assignee@example.com', 'Igor');
  outsider = await login('outsider@example.com', 'Olek');
  orgId = (await t.identity.listOrgs(admin.id))[0]!.id;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(admin.token), payload: { name: 'Private' } });
  projectId = (p.json() as { project: { id: Id } }).project.id;
});

afterAll(() => t?.close());

describe('workflow run participants (PLQ-608, D66)', () => {
  it('the run page is for participants; others see existence and status only', async () => {
    const wf = await createWorkflow({
      nodes: [n('start', 'start'), n('gate', 'approval', { approvers: [approver.id] }), n('end', 'end')],
      edges: [e('start', 'gate'), e('gate', 'end')],
    });
    const res = await t.app.inject({ method: 'POST', url: `/api/workflows/${wf}/runs`, headers: t.bearer(starter.token), payload: { projectId, context: { note: 'secret plan' } } });
    expect(res.statusCode, res.body).toBe(201);
    const run = await waitFor((res.json() as { run: WorkflowRunView }).run.id, (r) => r.status === 'blocked');

    for (const u of [starter, author, approver]) {
      const d = await detail(run.id, u);
      expect(d.restricted).toBeUndefined();
      expect(d.run.context['note']).toBe('secret plan');
      expect(d.approvals).toHaveLength(1);
      expect(await canSubscribe(u, run.id)).toBe(true);
      expect((await listed(run.id, u))?.context['note']).toBe('secret plan');
    }

    for (const u of [outsider, admin]) {
      const d = await detail(run.id, u);
      expect(d.restricted).toBe(true);
      expect(d.run.restricted).toBe(true);
      expect(d.run.status).toBe('blocked');
      expect(d.run.context).toEqual({});
      expect(d.approvals).toEqual([]);
      expect(d.artifacts).toEqual([]);
      expect(d.run.steps.length).toBeGreaterThan(0);
      for (const s of d.run.steps) {
        expect(s.input).toEqual({});
        expect(s.output).toBeNull();
        expect(s.log).toBe('');
      }
      expect(await canSubscribe(u, run.id)).toBe(false);
      const row = await listed(run.id, u);
      expect(row).toMatchObject({ id: run.id, status: 'blocked', restricted: true, context: {} });
    }

    // the list follows a project; `none` = runs without a project
    const noProject = await t.app.inject({ method: 'GET', url: '/api/workflows/runs?projectId=none', headers: t.bearer(starter.token) });
    expect((noProject.json() as { runs: WorkflowRunView[] }).runs.some((r) => r.id === run.id)).toBe(false);

    // only a participant adds an artifact
    const add = (u: U) => t.app.inject({ method: 'POST', url: `/api/workflows/runs/${run.id}/artifacts`, headers: t.bearer(u.token), payload: { name: 'notes', body: 'x' } });
    expect((await add(outsider)).statusCode).toBe(403);
    expect((await add(admin)).statusCode).toBe(403);
    expect((await add(starter)).statusCode).toBe(201);

    // the dashboard: artifacts only for participants
    const dash = workflowsDashboard(workflowsInternals.get(t.services)!.ctx);
    const artifactsOf = async (u: U, role: string) =>
      (await dash.collect({ orgId, userId: u.id, role, projectId: null } as never)).activity?.filter((a) => a.kind === 'artifact' && a.link === `/workflows/runs/${run.id}`) ?? [];
    expect(await artifactsOf(starter, 'member')).toHaveLength(1);
    expect(await artifactsOf(outsider, 'member')).toHaveLength(0);
    expect(await artifactsOf(admin, 'owner')).toHaveLength(0);

    // whoever decided a gate takes part (and the decision's comment never goes to the whole org)
    const decided = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${run.id}/approvals/gate`, headers: t.bearer(approver.token), payload: { decision: 'approve', comment: 'ok' } });
    expect(decided.statusCode, decided.body).toBe(200);
    expect((decided.json() as Detail).restricted).toBeUndefined();
  });

  it('the assignee of a human task step takes part; the error is shown to admins only', async () => {
    const wf = await createWorkflow({
      nodes: [n('start', 'start'), n('todo', 'human_task', { assignee: assignee.id }), n('end', 'end')],
      edges: [e('start', 'todo'), e('todo', 'end')],
    });
    const res = await t.app.inject({ method: 'POST', url: `/api/workflows/${wf}/runs`, headers: t.bearer(starter.token), payload: { projectId } });
    const run = await waitFor((res.json() as { run: WorkflowRunView }).run.id, (r) => r.status === 'blocked');
    expect((await detail(run.id, assignee)).restricted).toBeUndefined();
    expect(await canSubscribe(assignee, run.id)).toBe(true);
    expect((await detail(run.id, outsider)).restricted).toBe(true);

    // a task reassigned to someone else: the new assignee takes part too (live task lookup)
    const step = (await t.services.workflows.getRun(run.id))!.steps.find((s) => s.nodeId === 'todo')!;
    const taskId = (step.output as { taskId: string }).taskId;
    tasks.tasks.get(taskId)!.assignee = { kind: 'user', id: outsider.id };
    expect((await detail(run.id, outsider)).restricted).toBeUndefined();

    // fail the run: admins see the error, other non-participants do not
    const fail = await t.app.inject({
      method: 'POST',
      url: `/api/workflows/runs/${run.id}/steps/todo/complete`,
      headers: t.bearer(starter.token),
      payload: { failed: true, comment: 'private reason' },
    });
    expect(fail.statusCode, fail.body).toBe(200);
    const failed = await waitFor(run.id, (r) => r.status === 'failed');
    expect(failed.error).toContain('private reason');
    expect((await detail(run.id, admin)).run.error).toContain('private reason');
    expect((await detail(run.id, approver)).run.error).toBeNull();
    expect((await listed(run.id, approver))?.error).toBeNull();
    expect((await listed(run.id, admin))?.error).toContain('private reason');
  });
});
