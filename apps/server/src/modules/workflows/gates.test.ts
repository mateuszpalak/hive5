import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeRunners } from '../../../test/fake-runners.ts';
import type { AgentsService, AutomationsService, ChatService, Id, TasksService, WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeKind, WorkflowRun } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { WorkflowEngine } from './engine.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeTasks } from './test-fakes.ts';
import type { WorkflowApproval, WorkflowRunView } from './types.ts';

/**
 * PLAN §15.1 p.3a (agents never replace a human on a gate), p.3b (run provenance) and p.12
 * (gate rules card) against a real database.
 */

let t: TestApp;
let owner: { token: string; id: Id };
let bob: { token: string; id: Id };
let cara: { token: string; id: Id };
let orgId: Id;
let projectId: Id;
const agents = new FakeAgents();
const chat = new FakeChat();
let tasks: FakeTasks;
let reviewerId: Id;
const ci = { state: 'pending' as 'success' | 'failure' | 'pending', calls: 0, queries: [] as { repo?: string; repoId?: string; ref?: string; pullNumber?: number }[] };

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}, label = id): WorkflowNode => ({ id, kind, label, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string, condition?: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target, ...(condition ? { condition } : {}) });
const gate = (config: WorkflowNode['config']): WorkflowGraph => ({
  nodes: [n('start', 'start'), n('gate', 'approval', config, 'Approval'), n('end', 'end')],
  edges: [e('start', 'gate'), e('gate', 'end')],
});

const engine = (): WorkflowEngine => workflowsInternals.get(t.services)!.engine;

async function createWorkflow(graph: WorkflowGraph, projectIdOverride?: Id | null): Promise<Id> {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/workflows',
    headers: t.bearer(owner.token),
    payload: { name: 'Gate', graph, ...(projectIdOverride !== undefined ? { projectId: projectIdOverride } : {}) },
  });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { workflow: { id: Id } }).workflow.id;
}

async function start(workflowId: Id, body: Record<string, unknown> = {}, token = owner.token): Promise<WorkflowRunView> {
  const res = await t.app.inject({ method: 'POST', url: `/api/workflows/${workflowId}/runs`, headers: t.bearer(token), payload: body });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { run: WorkflowRunView }).run;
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

const blocked = (r: WorkflowRun) => r.status === 'blocked' || r.status === 'succeeded' || r.status === 'failed';

interface Detail {
  run: WorkflowRunView;
  approvals: WorkflowApproval[];
  gateAccess: Record<Id, { canDecide: boolean; canApprove: boolean; reason: string | null }>;
}

async function detail(runId: Id, token = owner.token): Promise<Detail> {
  const res = await t.app.inject({ method: 'GET', url: `/api/workflows/runs/${runId}`, headers: t.bearer(token) });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Detail;
}

function decide(runId: Id, token: string, decision: 'approve' | 'reject', extra: Record<string, unknown> = {}) {
  return t.app.inject({ method: 'POST', url: `/api/workflows/runs/${runId}/approvals/gate`, headers: t.bearer(token), payload: { decision, ...extra } });
}

const req = (d: Detail, id: string) => d.approvals.at(-1)!.card!.requirements.find((r) => r.id === id);

const runners = new FakeRunners();
let ownerDevice: Id;

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'], env: {} });
  tasks = new FakeTasks(t.bus);
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', chat as unknown as ChatService);
  t.services.provide('tasks', tasks as unknown as TasksService);
  // the automations module reads GitHub CI; a fake with the same method
  t.services.provide('automations', {
    async ciChecks(_orgId: Id, q: { repo?: string; repoId?: string; ref?: string; pullNumber?: number }) {
      ci.calls++;
      ci.queries.push(q);
      // like the GitHub integration: a PR resolves to its head commit
      return { configured: true, repo: q.repo ?? null, ref: q.ref ?? (q.pullNumber ? `pr${q.pullNumber}head000` : null), checks: [{ name: 'build', state: ci.state }] };
    },
  } as unknown as AutomationsService);
  const a = await t.login('ala@example.com', 'Ala');
  owner = { token: a.token, id: a.user.id };
  const b = await t.login('bob@example.com', 'Bob');
  bob = { token: b.token, id: b.user.id };
  const c = await t.login('cara@example.com', 'Cara');
  cara = { token: c.token, id: c.user.id };
  const orgs = (await t.app.inject({ method: 'GET', url: '/api/orgs', headers: t.bearer(owner.token) })).json() as { orgs: { id: Id }[] };
  orgId = orgs.orgs[0]!.id;
  // PLQ-574 (D60): automatic starts run on the author's sandboxed device
  ownerDevice = runners.add(owner.id, orgId).id;
  t.services.provide('runners', runners.service());
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Gates' } });
  projectId = (p.json() as { project: { id: Id } }).project.id;
  const reviewer = agents.add({ ...agentFixture(orgId, 'reviewer', 'Reviewer'), ownerId: bob.id }, () => ({ result: 'LGTM' }));
  reviewerId = reviewer.id;
  agents.add(agentFixture(orgId, 'worker', 'Worker'), () => ({ result: 'done' }));
});

afterAll(() => t.close());

describe('agent approvals (p.3a)', () => {
  it('an agent approval is recorded as its owner’s opinion and never passes the gate', async () => {
    const id = await createWorkflow(gate({ approvers: [bob.id] }));
    const run = await waitFor((await start(id)).id, blocked);
    expect(run.status).toBe('blocked');
    const view = await t.services.workflows.decideGateAsAgent!({ runId: run.id, nodeId: 'gate', agentId: reviewerId, decision: 'approve', comment: 'Looks good' });
    expect(view.status).toBe('blocked');
    let d = await detail(run.id);
    expect(d.approvals[0]!.status).toBe('pending');
    expect(d.approvals[0]!.agentOpinions).toMatchObject([{ agentId: reviewerId, ownerId: bob.id, decision: 'approve' }]);
    expect(req(d, 'no_agent_substitute')).toMatchObject({ state: 'pending' });
    expect(req(d, 'no_agent_substitute')!.detail).toContain('Reviewer (on behalf of: Bob)');
    expect(d.run.steps.find((s) => s.nodeId === 'gate')!.log).toContain('this is an opinion, not human approval (on behalf of the owner: Bob)');
    // the step carries the card too (WorkflowStep.rules)
    expect(d.run.steps.find((s) => s.nodeId === 'gate')!.rules?.satisfied).toBe(false);
    // an agent rejection does not close the gate either
    await t.services.workflows.decideGateAsAgent!({ runId: run.id, nodeId: 'gate', agentId: reviewerId, decision: 'reject' });
    expect((await t.services.workflows.getRun(run.id))!.status).toBe('blocked');
    // the human owner decides
    expect((await decide(run.id, bob.token, 'approve')).statusCode).toBe(200);
    d = await detail(run.id);
    expect((await waitFor(run.id, (r) => r.status === 'succeeded')).status).toBe('succeeded');
    expect(d.approvals[0]!.status).toBe('approved');
  });

  it('the agent’s owner (or an admin) can record its opinion over HTTP; it still does not count', async () => {
    const id = await createWorkflow(gate({ approvers: [cara.id] }));
    const run = await waitFor((await start(id)).id, blocked);
    const url = `/api/workflows/runs/${run.id}/approvals/gate/agent`;
    // cara is neither the reviewer's owner (bob) nor an admin
    const denied = await t.app.inject({ method: 'POST', url, headers: t.bearer(cara.token), payload: { agentId: reviewerId, decision: 'approve' } });
    expect(denied.statusCode).toBe(403);
    const ok = await t.app.inject({ method: 'POST', url, headers: t.bearer(bob.token), payload: { agentId: reviewerId, decision: 'approve', comment: 'Agent review: OK' } });
    expect(ok.statusCode, ok.body).toBe(200);
    const d = await detail(run.id);
    expect(d.run.status).toBe('blocked');
    expect(d.approvals.at(-1)!.status).toBe('pending');
    expect(d.approvals.at(-1)!.agentOpinions).toMatchObject([{ agentId: reviewerId, ownerId: bob.id, decision: 'approve' }]);
    const unknown = await t.app.inject({ method: 'POST', url, headers: t.bearer(owner.token), payload: { agentId: crypto.randomUUID(), decision: 'approve' } });
    expect(unknown.statusCode).toBe(404);
  });

  it('rejects agents of another org', async () => {
    const id = await createWorkflow(gate({ approvers: [bob.id] }));
    const run = await waitFor((await start(id)).id, blocked);
    const stranger = agents.add(agentFixture(crypto.randomUUID(), 'stranger'), () => ({ result: '' }));
    await expect(t.services.workflows.decideGateAsAgent!({ runId: run.id, nodeId: 'gate', agentId: stranger.id, decision: 'approve' })).rejects.toThrow(/Agent not found/);
  });
});

describe('gate rules card (p.12)', () => {
  it('org defaults: admins edit, members read; min approvals + independent review', async () => {
    const denied = await t.app.inject({ method: 'PUT', url: '/api/workflows/gate-rules/org', headers: t.bearer(bob.token), payload: { rules: { minApprovals: 2 } } });
    expect(denied.statusCode).toBe(403);
    const bad = await t.app.inject({ method: 'PUT', url: '/api/workflows/gate-rules/org', headers: t.bearer(owner.token), payload: { rules: { minApprovals: 0 } } });
    expect(bad.statusCode).toBe(400);
    const put = await t.app.inject({ method: 'PUT', url: '/api/workflows/gate-rules/org', headers: t.bearer(owner.token), payload: { rules: { minApprovals: 2, independentReview: true } } });
    expect(put.statusCode, put.body).toBe(200);
    const list = (await t.app.inject({ method: 'GET', url: '/api/workflows/gate-rules', headers: t.bearer(bob.token) })).json() as { org: { rules: unknown }; canEdit: boolean };
    expect(list).toMatchObject({ org: { rules: { minApprovals: 2, independentReview: true } }, canEdit: false });

    const id = await createWorkflow(gate({ approvers: [owner.id, bob.id, cara.id], criteria: 'ok' }));
    const run = await waitFor((await start(id)).id, blocked);
    let d = await detail(run.id);
    expect(req(d, 'min_approvals')).toMatchObject({ source: 'org', state: 'pending' });
    expect(req(d, 'independent_review')).toMatchObject({ source: 'org', state: 'pending' });
    // the run initiator cannot approve their own work, and the UI is told why
    const gateId = d.approvals[0]!.id;
    expect(d.gateAccess[gateId]).toMatchObject({ canDecide: true, canApprove: false });
    expect(d.gateAccess[gateId]!.reason).toContain('You cannot approve your own work');
    const own = await decide(run.id, owner.token, 'approve');
    expect(own.statusCode).toBe(403);
    expect(own.json().error.message).toContain('independent review');
    // two other people are needed
    expect((await decide(run.id, bob.token, 'approve')).statusCode).toBe(200);
    d = await detail(run.id);
    expect(d.run.status).toBe('blocked');
    expect(req(d, 'min_approvals')).toMatchObject({ state: 'pending', detail: '1 of 2 · Bob' });
    expect(d.run.steps.find((s) => s.nodeId === 'gate')!.log).toContain('waiting for: At least 2 human approvals');
    expect((await decide(run.id, cara.token, 'approve')).statusCode).toBe(200);
    expect((await waitFor(run.id, (r) => r.status !== 'blocked')).status).toBe('succeeded');
    await t.app.inject({ method: 'PUT', url: '/api/workflows/gate-rules/org', headers: t.bearer(owner.token), payload: { rules: {} } });
  });

  it('independent review excludes the task assignee', async () => {
    const task = await tasks.createTask({ orgId, projectId, title: 'Change', assignee: { kind: 'user', id: bob.id } }, { kind: 'user', id: owner.id });
    const id = await createWorkflow(gate({ approvers: [bob.id, cara.id], independentReview: true }));
    const run = await waitFor((await start(id, { taskId: task.id }, cara.token)).id, blocked);
    // cara started it, bob is assigned: nobody of the approvers is independent
    expect((await decide(run.id, bob.token, 'approve')).statusCode).toBe(403);
    expect((await decide(run.id, cara.token, 'approve')).statusCode).toBe(403);
    const d = await detail(run.id);
    expect(req(d, 'independent_review')).toMatchObject({ source: 'workflow', state: 'pending' });
    expect(req(d, 'independent_review')!.detail).toContain('Bob (assigned to the task)');
    // task context: the open gate's card is listed for the task
    const gates = (await t.app.inject({ method: 'GET', url: `/api/workflows/gates?taskId=${task.id}`, headers: t.bearer(bob.token) })).json() as {
      gates: { runId: Id; card: { satisfied: boolean } }[];
    };
    expect(gates.gates).toMatchObject([{ runId: run.id, card: { satisfied: false } }]);
    // an admin (the org owner) is independent and may decide
    expect((await decide(run.id, owner.token, 'approve')).statusCode).toBe(200);
    expect((await waitFor(run.id, (r) => r.status !== 'blocked')).status).toBe('succeeded');
  });

  it('criteria checklist: the gate passes once every criterion is confirmed', async () => {
    const id = await createWorkflow(gate({ approvers: [bob.id], criteria: '- Tests pass\n- Documentation updated' }));
    const run = await waitFor((await start(id)).id, blocked);
    expect((await decide(run.id, bob.token, 'approve', { checkedCriteria: ['c1'] })).statusCode).toBe(200);
    let d = await detail(run.id);
    expect(d.run.status).toBe('blocked');
    expect(req(d, 'criteria:c1')).toMatchObject({ state: 'met', label: 'Tests pass' });
    expect(req(d, 'criteria:c2')).toMatchObject({ state: 'pending' });
    // only deciders tick criteria
    const other = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${run.id}/approvals/gate/criteria`, headers: t.bearer(cara.token), payload: { itemId: 'c2', checked: true } });
    expect(other.statusCode).toBe(403);
    const tick = await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${run.id}/approvals/gate/criteria`, headers: t.bearer(bob.token), payload: { itemId: 'c2', checked: true } });
    expect(tick.statusCode, tick.body).toBe(200);
    expect((await waitFor(run.id, (r) => r.status !== 'blocked')).status).toBe('succeeded');
    d = await detail(run.id);
    expect(d.approvals[0]).toMatchObject({ status: 'approved', decidedBy: bob.id });
  });

  it('required CI checks block the gate until GitHub reports success; project rules add roles', async () => {
    const put = await t.app.inject({ method: 'PUT', url: `/api/workflows/gate-rules/projects/${projectId}`, headers: t.bearer(owner.token), payload: { rules: { requiredRoles: ['admin'] } } });
    expect(put.statusCode, put.body).toBe(200);
    ci.state = 'pending';
    const id = await createWorkflow(gate({ approvers: [bob.id], requiredChecks: ['build'] }), projectId);
    // a verified webhook payload (an automation passes the provenance) points the checks
    const hook = await t.services.workflows.startRun({
      workflowId: id,
      orgId,
      projectId,
      startedBy: { kind: 'user', id: owner.id },
      provenance: { kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false },
      context: { trigger: { repo: 'acme/app', pr: { number: 5, headSha: 'abc1234def' } } },
    });
    const run = await waitFor(hook.id, blocked);
    let d = await detail(run.id);
    expect(req(d, 'ci:build')).toMatchObject({ state: 'pending', source: 'workflow', detail: 'In progress (acme/app@abc1234)' });
    expect(req(d, 'role:admin')).toMatchObject({ source: 'project', state: 'pending' });
    expect(d.approvals[0]!.ciTarget).toEqual({ repo: 'acme/app', ref: 'abc1234def', pullNumber: 5 });
    // a required role holder (admin) is a decider and gets the request
    expect((await decide(run.id, bob.token, 'approve')).statusCode).toBe(200);
    expect((await decide(run.id, owner.token, 'approve')).statusCode).toBe(200);
    d = await detail(run.id);
    expect(d.run.status).toBe('blocked');
    ci.state = 'failure';
    await t.app.inject({ method: 'POST', url: `/api/workflows/runs/${run.id}/approvals/gate/rules/refresh`, headers: t.bearer(bob.token) });
    d = await detail(run.id);
    expect(req(d, 'ci:build')!.state).toBe('failed');
    expect(d.run.status).toBe('blocked');
    // PR context
    const prGates = (await t.app.inject({ method: 'GET', url: '/api/workflows/gates?repo=acme/app&number=5', headers: t.bearer(bob.token) })).json() as { gates: { runId: Id }[] };
    expect(prGates.gates.map((g) => g.runId)).toEqual([run.id]);
    // CI turns green: the periodic re-check closes the gate with the last approval
    ci.state = 'success';
    expect(await engine().pollCiGates()).toBeGreaterThanOrEqual(1);
    expect((await waitFor(run.id, (r) => r.status !== 'blocked')).status).toBe('succeeded');
    d = await detail(run.id);
    expect(d.approvals[0]).toMatchObject({ status: 'approved', decidedBy: owner.id });
    await t.app.inject({ method: 'DELETE', url: `/api/workflows/gate-rules/projects/${projectId}`, headers: t.bearer(owner.token) });
  });

  it('ignores a CI target posted by the starter; org checks stay pending without a trusted target', async () => {
    const put = await t.app.inject({ method: 'PUT', url: '/api/workflows/gate-rules/org', headers: t.bearer(owner.token), payload: { rules: { requiredChecks: ['build'] } } });
    expect(put.statusCode, put.body).toBe(200);
    ci.state = 'success';
    const id = await createWorkflow(gate({ approvers: [bob.id] }));
    // the work's author points the checks at some green commit: ignored
    const run = await waitFor(
      (await start(id, { context: { repo: 'acme/app', sha: 'green00', trigger: { pr: { number: 9, headSha: 'green00' } }, ciTarget: { repo: 'acme/app', ref: 'green00' } } })).id,
      blocked,
    );
    let d = await detail(run.id);
    expect(d.approvals[0]!.ciTarget).toBeNull();
    expect(req(d, 'ci:build')).toMatchObject({ source: 'org', state: 'pending' });
    expect((await decide(run.id, bob.token, 'approve')).statusCode).toBe(200);
    d = await detail(run.id);
    expect(d.run.status).toBe('blocked');
    // an admin's approval waives the requirement that has nothing to check
    expect((await decide(run.id, owner.token, 'approve')).statusCode).toBe(200);
    expect((await waitFor(run.id, (r) => r.status !== 'blocked')).status).toBe('succeeded');

    // a task linked to a PR: the PR is the trusted target, and the task panel lists the card
    const task = await tasks.createTask({ orgId, projectId, title: 'PR', source: { kind: 'github', url: 'https://github.com/acme/app/pull/21' } } as never, { kind: 'user', id: owner.id });
    ci.state = 'pending';
    const prRun = await waitFor((await start(id, { taskId: task.id })).id, blocked);
    d = await detail(prRun.id);
    expect(d.approvals[0]!.ciTarget).toEqual({ repo: 'acme/app', ref: null, pullNumber: 21 });
    expect(req(d, 'ci:build')).toMatchObject({ state: 'pending', detail: 'In progress (acme/app@pr21hea)' });
    const other = await tasks.createTask({ orgId, projectId, title: 'Ten sam PR', source: { kind: 'github', url: 'https://github.com/acme/app/pull/21' } } as never, { kind: 'user', id: owner.id });
    const cards = (await t.app.inject({ method: 'GET', url: `/api/workflows/gates?taskId=${other.id}`, headers: t.bearer(bob.token) })).json() as { gates: { runId: Id; pullRequest?: unknown }[] };
    expect(cards.gates).toMatchObject([{ runId: prRun.id, pullRequest: { repo: 'acme/app', number: 21 } }]);
    await engine().cancelRun({ runId: prRun.id, actingUserId: owner.id });
    await t.app.inject({ method: 'PUT', url: '/api/workflows/gate-rules/org', headers: t.bearer(owner.token), payload: { rules: {} } });
  });

  it('PLQ-457: CI check rules name a repository; a node may point ciRepo at a repository slug', async () => {
    const addRepo = async (name: string, source: string) => {
      const res = await t.app.inject({ method: 'POST', url: `/api/projects/${projectId}/repos`, headers: t.bearer(owner.token), payload: { name, source } });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { repo: { id: Id } }).repo.id;
    };
    const paymentsId = await addRepo('payments', 'acme/payments');
    const webId = await addRepo('web', 'acme/web');
    const putRules = (rules: unknown) => t.app.inject({ method: 'PUT', url: `/api/workflows/gate-rules/projects/${projectId}`, headers: t.bearer(owner.token), payload: { rules } });
    const bad = await putRules({ requiredChecks: ['build@nope'] });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('build@nope');
    expect((await putRules({ requiredChecks: ['build@payments', 'lint@acme/web'] })).statusCode).toBe(200);
    // org rules accept any repository of the org
    expect((await t.app.inject({ method: 'PUT', url: '/api/workflows/gate-rules/org', headers: t.bearer(owner.token), payload: { rules: { requiredChecks: ['x@zzz'] } } })).statusCode).toBe(400);

    ci.state = 'success';
    ci.queries.length = 0;
    const id = await createWorkflow(gate({ approvers: [bob.id], ciRepo: 'payments', ciRef: 'abc1234def' }), projectId);
    const run = await waitFor((await start(id)).id, blocked);
    let d = await detail(run.id);
    expect(d.approvals[0]!.ciTarget).toEqual({ repo: 'acme/payments', ref: 'abc1234def', pullNumber: null, repoId: paymentsId });
    expect(ci.queries.at(-1)).toMatchObject({ repo: 'acme/payments', repoId: paymentsId });
    const checks = (x: Detail) => x.approvals.at(-1)!.card!.requirements.filter((r) => r.kind === 'ci_check');
    expect(checks(d).map((r) => [r.id, r.label, r.state])).toEqual([['ci:build@payments', 'Check CI: build (payments)', 'met']]);
    await engine().cancelRun({ runId: run.id, actingUserId: owner.id });

    // a verified webhook from acme/web: only the web repository's check applies
    const hook = await t.services.workflows.startRun({
      workflowId: await createWorkflow(gate({ approvers: [bob.id] }), projectId),
      orgId,
      projectId,
      startedBy: { kind: 'user', id: owner.id },
      provenance: { kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false },
      context: { trigger: { repo: 'acme/web', repoId: webId, pr: { number: 8, headSha: 'fed4321abc' } } },
    });
    const webRun = await waitFor(hook.id, blocked);
    d = await detail(webRun.id);
    expect(d.approvals[0]!.ciTarget).toEqual({ repo: 'acme/web', ref: 'fed4321abc', pullNumber: 8, repoId: webId });
    expect(checks(d).map((r) => [r.id, r.state])).toEqual([['ci:lint@acme/web', 'pending']]);
    expect(checks(d)[0]!.detail).toContain('was not reported yet');
    await engine().cancelRun({ runId: webRun.id, actingUserId: owner.id });
    await t.app.inject({ method: 'DELETE', url: `/api/workflows/gate-rules/projects/${projectId}`, headers: t.bearer(owner.token) });
  });

  it('the run project is the task’s / the workflow’s project (project rules cannot be dodged)', async () => {
    const q = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'No rules' } });
    const otherProject = (q.json() as { project: { id: Id } }).project.id;
    const task = await tasks.createTask({ orgId, projectId, title: 'Strict project' }, { kind: 'user', id: owner.id });
    const id = await createWorkflow(gate({ approvers: [bob.id] }));
    const res = await t.app.inject({ method: 'POST', url: `/api/workflows/${id}/runs`, headers: t.bearer(bob.token), payload: { taskId: task.id, projectId: otherProject } });
    expect(res.statusCode).toBe(400);
    const bound = await createWorkflow(gate({ approvers: [bob.id] }), otherProject);
    expect((await t.app.inject({ method: 'POST', url: `/api/workflows/${bound}/runs`, headers: t.bearer(bob.token), payload: { taskId: task.id } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'POST', url: `/api/workflows/${bound}/runs`, headers: t.bearer(bob.token), payload: { projectId } })).statusCode).toBe(400);
    // without an explicit project the task's project is used
    const ok = await start(id, { taskId: task.id }, bob.token);
    expect(ok.projectId).toBe(projectId);
  });

  it('members cannot weaken the gate rules of a saved workflow', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/workflows',
      headers: t.bearer(bob.token),
      payload: { name: 'Mine', graph: gate({ approvers: [owner.id], requiredChecks: ['build'] }) },
    });
    const wf = (res.json() as { workflow: { id: Id } }).workflow;
    const put = await t.app.inject({ method: 'PUT', url: `/api/workflows/${wf.id}`, headers: t.bearer(bob.token), payload: { graph: gate({ approvers: [owner.id] }) } });
    expect(put.statusCode).toBe(403);
    expect(put.json().error.message).toContain('gate rules');
  });

  it('the dashboard decision shows the card in short', async () => {
    const id = await createWorkflow(gate({ approvers: [bob.id], criteria: '- A\n- B' }));
    const run = await waitFor((await start(id)).id, blocked);
    const { workflowsDashboard } = await import('./dashboard.ts');
    const contribution = await workflowsDashboard(workflowsInternals.get(t.services)!.ctx).collect({ orgId, userId: bob.id, role: 'member', projectId: null } as never);
    const item = contribution.decisions!.find((x) => x.ref['runId'] === run.id)!;
    expect(item.ref).toMatchObject({ rulesMet: '1', rulesTotal: '4', rulesSatisfied: 'false' });
    expect(item.detail).toContain('Gate rules: 1 of 4 · waiting for: Approval of the designated person, A, B');
  });
});

describe('run provenance (p.3b)', () => {
  it('records why a run started and restricts untrusted agent steps', async () => {
    const graph: WorkflowGraph = {
      nodes: [n('start', 'start'), n('work', 'agent', { agentSlug: 'worker', instruction: 'Do it', runner: 'my-device' }), n('end', 'end')],
      edges: [e('start', 'work'), e('work', 'end')],
    };
    const id = await createWorkflow(graph);
    const mine = await waitFor((await start(id)).id, (r) => r.status === 'succeeded');
    expect(mine.provenance).toEqual({ kind: 'user', actorId: owner.id, onBehalfOfOwner: true });
    const trusted = agents.callsFor('worker').at(-1)!.options;
    expect(trusted.runnerTarget).toBeUndefined(); // D65: the step's runner is ignored
    expect(trusted.context?.provenance).toEqual({ kind: 'workflow', sourceId: mine.id, onBehalfOfOwner: true });

    // started for a webhook (e.g. by an automation): no owner authority; PLQ-574 (D60): on the
    // author's device from "Where to run" (sandboxed, network restricted), no longer the server
    const hook = await t.services.workflows.startRun({
      workflowId: id,
      orgId,
      startedBy: { kind: 'user', id: owner.id },
      provenance: { kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: true },
    });
    const done = await waitFor(hook.id, (r) => r.status === 'succeeded');
    expect(done.provenance).toEqual({ kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false });
    const untrusted = agents.callsFor('worker').at(-1)!.options;
    expect(untrusted.runnerTarget).toBe(`device:${ownerDevice}`);
    expect(untrusted.context?.provenance).toEqual({ kind: 'workflow', sourceId: hook.id, onBehalfOfOwner: false });
    expect(done.steps.find((s) => s.nodeId === 'work')!.log).toContain('without the owner permissions (Webhook)');
    // listed runs carry provenance too
    const list = (await t.app.inject({ method: 'GET', url: `/api/workflows/runs?workflowId=${id}`, headers: t.bearer(owner.token) })).json() as { runs: WorkflowRunView[] };
    expect(list.runs.map((r) => r.provenance?.kind).sort()).toEqual(['user', 'webhook']);
  });
});
