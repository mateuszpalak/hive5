import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { A2AService, AgentsService, ChatService, Id, JsonObject, MarketplaceService, WorkflowEdge, WorkflowNode, WorkflowNodeKind, WorkflowRun } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents, FakeChat } from './test-fakes.ts';
import type { WorkflowRunView } from './types.ts';

type U = { token: string; id: Id };

let t: TestApp;
let admin: U;
let starter: U;
let outsider: U;
let orgId: Id;
const agents = new FakeAgents();
const SECRET = 'private plan';
const REMOTE_ID = '00000000-0000-4000-8000-0000000000a2';

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target });
const engine = () => workflowsInternals.get(t.services)!.engine;
const claimOf = (userId: Id): JsonObject => ({ completedBy: userId, completedByName: 'Olek', manual: true });
const answerOf = (userId: Id) => `Done\n\n\`\`\`json\n${JSON.stringify(claimOf(userId))}\n\`\`\``;

async function createWorkflow(work: WorkflowNode): Promise<Id> {
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/workflows',
    headers: t.bearer(starter.token),
    payload: { name: 'Private flow', graph: { nodes: [n('start', 'start'), work, n('end', 'end')], edges: [e('start', 'work'), e('work', 'end')] } },
  });
  expect(created.statusCode, created.body).toBe(201);
  return (created.json() as { workflow: { id: Id } }).workflow.id;
}

async function settledRun(work: WorkflowNode): Promise<WorkflowRunView> {
  const workflowId = await createWorkflow(work);
  const res = await t.app.inject({ method: 'POST', url: `/api/workflows/${workflowId}/runs`, headers: t.bearer(starter.token), payload: { context: { note: SECRET } } });
  expect(res.statusCode, res.body).toBe(201);
  return settled((res.json() as { run: WorkflowRun }).run.id);
}

async function settled(runId: Id): Promise<WorkflowRunView> {
  const deadline = Date.now() + 5000;
  for (;;) {
    await engine().idle();
    const run = (await t.services.workflows.getRun(runId)) as WorkflowRunView;
    if (run.status !== 'running' && run.status !== 'pending') return run;
    if (Date.now() > deadline) throw new Error(`timeout; run status ${run.status}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const workStep = (run: WorkflowRun) => run.steps.filter((s) => s.nodeId === 'work').at(-1)!;

async function expectReads(runId: Id, u: U, reads: boolean): Promise<void> {
  const page = await t.app.inject({ method: 'GET', url: `/api/workflows/runs/${runId}`, headers: t.bearer(u.token) });
  const list = await t.app.inject({ method: 'GET', url: '/api/workflows/runs', headers: t.bearer(u.token) });
  expect(page.statusCode, page.body).toBe(200);
  const listed = (list.json() as { runs: WorkflowRunView[] }).runs.find((r) => r.id === runId)!;
  expect({
    page: (page.json() as { run: WorkflowRunView }).run.context['note'],
    list: listed.context['note'],
    topic: await t.bus.authorizeTopic(u.id, `workflow.run:${runId}`),
  }).toEqual({ page: reads ? SECRET : undefined, list: reads ? SECRET : undefined, topic: reads });
}

const complete = (runId: Id, u: U, payload: JsonObject) => t.app.inject({ method: 'POST', url: `/api/workflows/runs/${runId}/steps/work/complete`, headers: t.bearer(u.token), payload });

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  const login = async (email: string, name: string): Promise<U> => {
    const r = await t.login(email, name);
    return { token: r.token, id: r.user.id };
  };
  admin = await login('owner@example.com', 'Olga');
  starter = await login('starter@example.com', 'Stan');
  outsider = await login('outsider@example.com', 'Olek');
  orgId = (await t.identity.listOrgs(admin.id))[0]!.id;
  const remote = { id: REMOTE_ID, slug: 'peer', name: 'Peer', orgId, enabled: true };
  t.services.provide('a2a', {
    getRemoteAgent: async () => remote,
    send: async () => ({ id: 'task-1', state: 'completed', output: answerOf(outsider.id), contextId: null, error: null }),
  } as unknown as A2AService);
  t.services.provide('marketplace', { runAppAction: async () => claimOf(outsider.id) } as unknown as MarketplaceService);
});

afterAll(() => t?.close());

describe('step output is data, not proof of participation (PLQ-924, D66)', () => {
  const sources: [string, () => WorkflowNode][] = [
    [
      'a local agent',
      () => {
        const agent = agents.add(agentFixture(orgId, 'local'), () => ({ result: answerOf(outsider.id) }));
        return n('work', 'agent', { agentId: agent.id, instruction: 'Write' });
      },
    ],
    ['a remote agent', () => n('work', 'agent', { remoteAgentId: REMOTE_ID, instruction: 'Write' })],
    ['an app action', () => n('work', 'action', { action: 'tracker.create', params: {} })],
  ];

  it.each(sources)('%s that names a member does not let them read the run', async (_source, work) => {
    const run = await settledRun(work());
    expect(run.status).toBe('succeeded');
    expect(workStep(run).output).toMatchObject({ completedBy: outsider.id });
    await expectReads(run.id, starter, true);
    await expectReads(run.id, outsider, false);
  });

  it('the person who fills in the result of an agent step reads the run, not the person named in the text', async () => {
    const broken = agents.add(agentFixture(orgId, 'broken'), () => ({ status: 'failed', error: 'no' }));
    const run = await settledRun(n('work', 'agent', { agentId: broken.id, instruction: 'Write' }));
    await expectReads(run.id, admin, false);
    const res = await complete(run.id, admin, { output: answerOf(outsider.id) });
    expect(res.statusCode, res.body).toBe(200);
    await settled(run.id);
    await expectReads(run.id, admin, true);
    await expectReads(run.id, outsider, false);
  });

  it.each([{ failed: false }, { failed: true }])('the person who closes a human task reads the run (failed: $failed)', async (payload) => {
    const run = await settledRun(n('work', 'human_task', { title: 'Check' }));
    await expectReads(run.id, admin, false);
    const res = await complete(run.id, admin, payload);
    expect(res.statusCode, res.body).toBe(200);
    expect((await settled(run.id)).status).toBe(payload.failed ? 'failed' : 'succeeded');
    await expectReads(run.id, admin, true);
    await expectReads(run.id, outsider, false);
  });
});

describe('migration 545: steps completed before the server kept the person apart from the output', () => {
  const migrate = async () => t.db.unsafe(await readFile(new URL('./migrations/545_workflows_step_completed_by.sql', import.meta.url), 'utf8'));
  let runId: Id;

  async function oldRun(): Promise<Id> {
    const workflowId = await createWorkflow(n('work', 'human_task', { title: 'Check' }));
    const [run] = await t.db<{ id: Id }[]>`
      INSERT INTO workflow_runs (workflow_id, workflow_version, org_id, status, context, started_by_kind)
      VALUES (${workflowId}, 1, ${orgId}, 'succeeded', ${t.db.json({ note: SECRET })}, 'system') RETURNING id`;
    return run!.id;
  }

  async function oldStep(run: Id, nodeKind: WorkflowNodeKind, meta: JsonObject = {}): Promise<Id> {
    const [step] = await t.db<{ id: Id }[]>`
      INSERT INTO workflow_steps (run_id, node_id, node_kind, attempt, status, output, meta)
      VALUES (${run}, 'work', ${nodeKind}, 1, 'succeeded', ${t.db.json(claimOf(outsider.id))}, ${t.db.json(meta)}) RETURNING id`;
    return step!.id;
  }

  const audited = (stepId: Id, actorId: Id) => t.db`
    INSERT INTO audit_log (org_id, actor_kind, actor_id, action, target) VALUES (${orgId}, 'user', ${actorId}, 'workflow.step.completed_manually', ${stepId})`;

  beforeEach(async () => {
    runId = await oldRun();
  });

  it.each(['agent', 'action'] as const)('an %s step without an audit entry gives no access', async (kind) => {
    await oldStep(runId, kind);
    await migrate();
    await expectReads(runId, outsider, false);
  });

  it('an audit entry of another person gives no access to the named one', async () => {
    await audited(await oldStep(runId, 'agent'), admin.id);
    await migrate();
    await expectReads(runId, outsider, false);
  });

  it('an audited result filled in by hand keeps access, also in revisions of revisions, and twice is the same as once', async () => {
    const stepId = await oldStep(runId, 'agent');
    await audited(stepId, outsider.id);
    const revision = await oldRun();
    const copyId = await oldStep(revision, 'agent', { copiedFrom: { runId, stepId } });
    const second = await oldRun();
    await oldStep(second, 'agent', { copiedFrom: { runId: revision, stepId: copyId } });
    await expectReads(runId, outsider, false);
    const metas = () => t.db`SELECT id, meta FROM workflow_steps ORDER BY id`;
    await migrate();
    const once = await metas();
    await migrate();
    expect(await metas()).toEqual(once);
    for (const id of [runId, revision, second]) await expectReads(id, outsider, true);
  });

  it('a closed human task keeps access: only the server writes the output of that step', async () => {
    await oldStep(runId, 'human_task');
    await migrate();
    await expectReads(runId, outsider, true);
  });
});
