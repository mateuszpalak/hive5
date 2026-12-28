import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AgentsService, Handoff, Id, WorkflowRun } from '@hive/contracts';
import { createTestApp, waitUntil, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';
import { workflowsInternals } from './index.ts';
import { restrictRunView } from './participants.ts';
import { agentFixture, FakeAgents } from './test-fakes.ts';
import type { WorkflowRunView } from './types.ts';

type Person = { token: string; id: Id };

let t: TestApp;
let admin: Person;
let starter: Person;
let outsider: Person;
let executor: Person;
let orgId: Id;
const agents = new FakeAgents();
const runners = new FakeRunners();

async function post<T>(url: string, by: Person, payload: object): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: 'POST', url, headers: t.bearer(by.token), payload });
  return { status: res.statusCode, body: res.json() as T };
}

async function settledRun(runId: Id, status: WorkflowRun['status']): Promise<WorkflowRun> {
  return waitUntil(async () => {
    await workflowsInternals.get(t.services)!.engine.idle();
    const run = (await t.services.workflows.getRun(runId))!;
    return run.status === status && run;
  });
}

async function startedRun(agentSlug: string, status: WorkflowRun['status']): Promise<Id> {
  const node = (id: string, kind: string, config = {}) => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
  const graph = {
    nodes: [node('start', 'start'), node('work', 'agent', { agentSlug, instruction: 'Do it' }), node('end', 'end')],
    edges: [
      { id: 'a', source: 'start', target: 'work' },
      { id: 'b', source: 'work', target: 'end' },
    ],
  };
  const created = await post<{ workflow: { id: Id } }>('/api/workflows', starter, { name: `W ${crypto.randomUUID().slice(0, 6)}`, graph });
  const started = await post<{ run: { id: Id } }>(`/api/workflows/${created.body.workflow.id}/runs`, starter, {});
  await settledRun(started.body.run.id, status);
  return started.body.run.id;
}

const handOff = (by: Person, runId: Id) =>
  post<{ handoff: Handoff }>('/api/team/handoffs', by, { executorId: executor.id, source: { kind: 'workflow_step', id: runId, nodeId: 'work', title: 'Please help' } });

const accept = (handoffId: Id) => post<{ handoff: Handoff }>(`/api/team/handoffs/${handoffId}/decide`, executor, { decision: 'accept', runnerTarget: 'my-device' });

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows', 'team'], env: { HIVE_TEAM_BACKGROUND: '0' } });
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('runners', runners.service());
  const person = async (name: string): Promise<Person> => {
    const session = await t.login(`${name}@example.com`, name);
    return { token: session.token, id: session.user.id };
  };
  admin = await person('admin');
  starter = await person('starter');
  outsider = await person('outsider');
  executor = await person('executor');
  orgId = (await t.identity.listOrgs(admin.id))[0]!.id;
  for (const p of [admin, starter, executor]) runners.add(p.id, orgId);
  agents.add(agentFixture(orgId, 'broken'), (o) => (o.executorUserId ? { result: 'ok' } : { error: 'The tool returned an error' }));
  agents.add(agentFixture(orgId, 'limited'), (o) => (o.executorUserId ? { result: 'ok' } : { error: 'The Claude account usage limit is used up' }));
  agents.add(agentFixture(orgId, 'fine'), () => ({ result: 'ok' }));
  await t.app.inject({ method: 'PUT', url: '/api/team/settings', headers: t.bearer(executor.token), payload: { acceptsRequests: true } });
});

afterAll(() => t.close());

it('PLQ-877: a member cannot retry the run of someone else through a handoff', async () => {
  const runId = await startedRun('broken', 'failed');
  expect((await post(`/api/workflows/runs/${runId}/retry`, outsider, {})).status).toBe(403);
  expect((await handOff(outsider, runId)).status).toBe(403);
  await expect(t.services.workflows.handoffStep({ runId, nodeId: 'work', executorUserId: executor.id, actingUserId: outsider.id })).rejects.toThrow(/started the run or an admin/);
  expect((await t.services.workflows.getRun(runId))!.status).toBe('failed');
  expect(agents.callsFor('broken')).toHaveLength(1);
});

it('PLQ-877: only a step that failed or waits for another person is handed off', async () => {
  const runId = await startedRun('fine', 'succeeded');
  expect((await handOff(starter, runId)).status).toBe(409);
});

it('the starter and an admin hand off a failed or blocked step', async () => {
  const failed = await handOff(starter, await startedRun('broken', 'failed'));
  expect(failed.status).toBe(201);
  expect((await accept(failed.body.handoff.id)).status).toBe(200);
  await settledRun(failed.body.handoff.source.id!, 'succeeded');
  expect(agents.callsFor('broken').at(-1)!.options).toMatchObject({ actingUserId: starter.id, executorUserId: executor.id });

  const blocked = await handOff(admin, await startedRun('limited', 'blocked'));
  expect(blocked.status).toBe(201);
  expect((await accept(blocked.body.handoff.id)).status).toBe(200);
  const finished = await settledRun(blocked.body.handoff.source.id!, 'succeeded');
  expect(finished.payer?.userId).toBe(starter.id);
  expect(finished.stepPayers).toEqual({ work: executor.id });
  expect(restrictRunView(finished as WorkflowRunView, { showError: false }).stepPayers).toEqual({});
});

it('PLQ-877: a request is checked again when it is accepted', async () => {
  const runId = await startedRun('limited', 'blocked');
  const first = await handOff(starter, runId);
  const second = await handOff(starter, runId);
  expect((await accept(first.body.handoff.id)).status).toBe(200);
  await settledRun(runId, 'succeeded');
  expect((await accept(second.body.handoff.id)).status).toBe(409);
});
