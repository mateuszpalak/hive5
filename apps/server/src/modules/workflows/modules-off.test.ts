import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentsService, ChatService, Id, WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeKind } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents, FakeChat } from './test-fakes.ts';
import type { WorkflowRunView } from './types.ts';

// PLQ-641 (D86): workflows turned off in an org: no new run starts (by hand, from an automation or
// a task: 404 `module_off`), a run that already runs finishes, the pickers of other modules offer
// no workflow, and turning it on again starts runs as before.

let t: TestApp;
let owner: { token: string; id: Id };
let orgId: Id;
const agents = new FakeAgents();
let release!: () => void;

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target });
const graph: WorkflowGraph = {
  nodes: [n('start', 'start'), n('work', 'agent', { agentSlug: 'slow', instruction: 'Do it' }), n('end', 'end')],
  edges: [e('start', 'work'), e('work', 'end')],
};

const engine = () => workflowsInternals.get(t.services)!.engine;
const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: { ...t.bearer(owner.token), 'x-hive-org': orgId }, ...(payload !== undefined ? { payload: payload as object } : {}) });

async function waitFor(runId: Id, pred: (r: WorkflowRunView) => boolean): Promise<WorkflowRunView> {
  const deadline = Date.now() + 5000;
  for (;;) {
    await engine().idle();
    await t.bus.idle();
    const run = (await t.services.workflows.getRun(runId)) as WorkflowRunView;
    if (pred(run)) return run;
    if (Date.now() > deadline) throw new Error(`timeout; run status ${run.status}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const setModule = async (enabled: boolean) => expect((await api('PUT', `/api/orgs/${orgId}/modules/workflows`, { enabled })).statusCode).toBe(200);
/** a start as an automation's "start workflow" action passes it */
const automationStart = (workflowId: Id) =>
  t.services.workflows.startRun({ workflowId, orgId, startedBy: { kind: 'system' }, provenance: { kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false } });

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows', 'tasks'] });
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  const a = await t.login('owner@example.com', 'Ola');
  owner = { token: a.token, id: a.user.id };
  orgId = (await t.identity.listOrgs(owner.id))[0]!.id;
  let calls = 0;
  agents.add(agentFixture(orgId, 'slow'), () => {
    // the first run waits until the test lets it finish (it runs across the switch)
    if (calls++ > 0) return { result: 'ok' };
    return new Promise((resolve) => (release = () => resolve({ result: 'ok' })));
  });
});

afterAll(() => t?.close());

describe('workflows turned off in an org (PLQ-641, D86)', () => {
  let workflowId: Id;
  let runningId: Id;

  it('starts runs while on', async () => {
    const res = await api('POST', '/api/workflows', { name: 'Slow', graph });
    expect(res.statusCode, res.body).toBe(201);
    workflowId = res.json<{ workflow: { id: Id } }>().workflow.id;
    const run = await api('POST', `/api/workflows/${workflowId}/runs`, {});
    expect(run.statusCode, run.body).toBe(201);
    runningId = run.json<{ run: { id: Id } }>().run.id;
    await waitFor(runningId, (r) => r.steps.some((s) => s.nodeId === 'work' && s.status === 'running'));
    expect(((await api('GET', '/api/tasks/workflows')).json() as { available: boolean; workflows: unknown[] }).workflows).toHaveLength(1);
  });

  it('while off: no new run from anywhere, the running one finishes', async () => {
    await setModule(false);
    const manual = await api('POST', `/api/workflows/${workflowId}/runs`, {});
    expect(manual.statusCode).toBe(404);
    expect(manual.json<{ error: { code: string } }>().error.code).toBe('module_off');
    // automations and tasks start through the service: refused with module_off as well
    await expect(automationStart(workflowId)).rejects.toMatchObject({ status: 404, code: 'module_off' });
    // the tasks picker offers no workflow to start
    expect((await api('GET', '/api/tasks/workflows')).json()).toEqual({ available: false, listable: false, workflows: [] });

    // the run that was already running goes on and finishes
    release();
    const done = await waitFor(runningId, (r) => r.status !== 'running');
    expect(done.status).toBe('succeeded');
    const [count] = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM workflow_runs WHERE org_id = ${orgId}`;
    expect(count!.n).toBe(1);
  });

  it('on again: runs start as before', async () => {
    await setModule(true);
    const res = await api('POST', `/api/workflows/${workflowId}/runs`, {});
    expect(res.statusCode, res.body).toBe(201);
    expect((await waitFor(res.json<{ run: { id: Id } }>().run.id, (r) => r.status !== 'running')).status).toBe('succeeded');
    // an automation's start is accepted again (it then waits for the author's device, D60)
    expect((await automationStart(workflowId)).status).not.toBe('failed');
    expect(((await api('GET', '/api/tasks/workflows')).json() as { available: boolean }).available).toBe(true);
  });
});
