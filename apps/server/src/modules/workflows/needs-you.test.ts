import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentsService, DashboardData, DashboardDecision, Id, WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeKind } from '@hive/contracts';
import { createTestApp, waitUntil, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';
import { stepsAfter } from './blocked-work.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents } from './test-fakes.ts';

type Person = { token: string; id: Id };

const node = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const edge = (source: string, target: string, condition?: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target, ...(condition ? { condition } : {}) });

const DELIVERY: WorkflowGraph = {
  nodes: [
    node('start', 'start'),
    node('build', 'agent', { agentSlug: 'builder', instruction: 'Do it' }),
    node('gate', 'approval', { criteria: 'It works' }),
    node('notes', 'agent', { agentSlug: 'builder', instruction: 'Write notes' }),
    node('ship', 'agent', { agentSlug: 'builder', instruction: 'Ship it' }),
    node('end', 'end'),
  ],
  edges: [edge('start', 'build'), edge('build', 'gate'), edge('gate', 'notes', 'approved'), edge('gate', 'build', 'rejected'), edge('notes', 'ship'), edge('ship', 'end')],
};

let t: TestApp;
let admin: Person;
let starter: Person;
let orgId: Id;
let workflowId: Id;
const runners = new FakeRunners();

async function decisionsOf(by: Person, runId: Id): Promise<DashboardDecision[]> {
  const data = (await t.app.inject({ method: 'GET', url: '/api/dashboard', headers: t.bearer(by.token) })).json() as DashboardData;
  return data.decisions.filter((d) => d.ref['runId'] === runId);
}

async function settled(runId: Id): Promise<void> {
  await waitUntil(async () => {
    await workflowsInternals.get(t.services)!.engine.idle();
    return (await t.services.workflows.getRun(runId))?.status === 'blocked';
  });
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows', 'dashboard'] });
  const agents = new FakeAgents();
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('runners', runners.service());
  const person = async (name: string): Promise<Person> => {
    const session = await t.login(`${name}@example.com`, name);
    return { token: session.token, id: session.user.id };
  };
  admin = await person('admin');
  starter = await person('starter');
  orgId = (await t.identity.listOrgs(admin.id))[0]!.id;
  agents.add(agentFixture(orgId, 'builder'), () => ({ result: 'ok' }));
  const created = await t.app.inject({ method: 'POST', url: '/api/workflows', headers: t.bearer(starter.token), payload: { name: 'Delivery', graph: DELIVERY } });
  expect(created.statusCode, created.body).toBe(201);
  workflowId = (created.json() as { workflow: { id: Id } }).workflow.id;
});

afterAll(() => t?.close());
beforeEach(() => runners.clear());

describe('how much work waits for an item (D190)', () => {
  it('counts the unfinished steps after it on the way forward, not a loop back and not the end', () => {
    expect(stepsAfter(DELIVERY, 'build', new Set())).toEqual(['gate', 'notes', 'ship']);
    expect(stepsAfter(DELIVERY, 'gate', new Set(['build']))).toEqual(['notes', 'ship']);
    expect(stepsAfter(DELIVERY, 'gate', new Set(['build', 'notes']))).toEqual(['ship']);
    expect(stepsAfter(DELIVERY, 'ship', new Set())).toEqual([]);
  });

  it('a gate carries it to the dashboard', async () => {
    const run = await t.services.workflows.startRun({ workflowId, orgId, startedBy: { kind: 'user', id: starter.id } });
    await settled(run.id);
    expect(await decisionsOf(starter, run.id)).toMatchObject([{ kind: 'workflow_gate', blocks: 3 }]);
  });
});

describe('a step without a device (D190)', () => {
  it('waits in "Needs you" for its payer only, with the reason and no quick fix', async () => {
    const run = await t.services.workflows.startRun({
      workflowId,
      orgId,
      startedBy: { kind: 'system' },
      provenance: { kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false },
    });
    await settled(run.id);
    const [item, ...more] = await decisionsOf(starter, run.id);
    expect(more).toEqual([]);
    expect(item).toMatchObject({
      kind: 'workflow_blocked',
      title: 'Did not start on your device: build',
      detail: 'Add a device (the desktop app or a VPS) or hand it off.',
      link: `/workflows/runs/${run.id}?gate=build`,
      ref: { nodeId: 'build', deviceHold: 'no_device' },
      blocks: 4,
    });
    expect(item!.ref).not.toHaveProperty('fix');
    expect(await decisionsOf(admin, run.id)).toEqual([]);
  });

  it('is not listed while it only waits for a device that is offline', async () => {
    runners.add(starter.id, orgId, { online: false });
    const run = await t.services.workflows.startRun({
      workflowId,
      orgId,
      startedBy: { kind: 'system' },
      provenance: { kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false },
    });
    await settled(run.id);
    expect(await decisionsOf(starter, run.id)).toEqual([]);
  });
});

describe('a step to check by hand (D11, D66)', () => {
  it('tells an admin outside the run that it waits, but not why', async () => {
    const run = await t.services.workflows.startRun({ workflowId, orgId, startedBy: { kind: 'user', id: starter.id } });
    await settled(run.id);
    await t.db`
      UPDATE workflow_steps SET status = 'needs_review', review = ${t.db.json({ reason: 'Secret customer name', requestedAt: new Date().toISOString() })}
      WHERE run_id = ${run.id} AND node_id = 'build'`;
    const review = async (by: Person) => (await decisionsOf(by, run.id)).find((d) => d.kind === 'workflow_review');
    expect(await review(starter)).toMatchObject({ detail: 'Secret customer name' });
    const forAdmin = await review(admin);
    expect(forAdmin).toBeTruthy();
    expect(JSON.stringify(forAdmin)).not.toContain('Secret customer name');
  });
});
