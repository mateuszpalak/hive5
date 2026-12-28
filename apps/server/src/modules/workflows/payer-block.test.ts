import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NO_DEVICE_MARK, NO_RUNNER_MARK, type AgentsService, type DashboardData, type DashboardDecision, type Id, type InboxResponse, type WorkflowRun } from '@hive/contracts';
import { createTestApp, waitUntil, type TestApp } from '../../../test/helpers.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents } from './test-fakes.ts';

type Person = { token: string; id: Id };

const BLOCKS = [
  {
    payerBlocked: 'no_account',
    fix: 'connect_account',
    error: 'The person starting the agent has no connected Codex account',
    log: 'no connected Codex account',
    title: 'No connected Codex account for the step "Build"',
  },
  { payerBlocked: 'limit', fix: 'free_limit', error: 'The Codex usage limit is used up', log: 'the Codex limit is used up', title: 'Your Codex limit ran out at the step "Build"' },
  { payerBlocked: 'no_runner', fix: 'add_device', error: `${NO_DEVICE_MARK}: add one. ${NO_RUNNER_MARK}.`, log: NO_DEVICE_MARK, title: 'You have no device to run the step "Build"' },
  {
    payerBlocked: 'no_runner',
    fix: 'check_devices',
    error: `None of your devices came online within 24 hours. ${NO_RUNNER_MARK}.`,
    log: 'None of your devices came online',
    title: 'None of your devices could run the step "Build"',
  },
] as const;

let t: TestApp;
let admin: Person;
let starter: Person;
let outsider: Person;
let executor: Person;
let orgId: Id;
const agents = new FakeAgents();

const get = async <T>(url: string, by: Person): Promise<T> => (await t.app.inject({ method: 'GET', url, headers: t.bearer(by.token) })).json() as T;
const post = (url: string, by: Person) => t.app.inject({ method: 'POST', url, headers: t.bearer(by.token), payload: {} });
const retry = (runId: Id, by: Person) => post(`/api/workflows/runs/${runId}/steps/work/retry-payer`, by);

async function blockedFor(by: Person, runId: Id): Promise<DashboardDecision[]> {
  const { decisions } = await get<DashboardData>('/api/dashboard', by);
  return decisions.filter((d) => d.kind === 'workflow_blocked' && d.ref['runId'] === runId);
}

async function settledRun(runId: Id, status: WorkflowRun['status']): Promise<WorkflowRun> {
  return waitUntil(async () => {
    await workflowsInternals.get(t.services)!.engine.idle();
    const run = (await t.services.workflows.getRun(runId))!;
    return run.status === status && run;
  });
}

async function startedRun(agentSlug: string): Promise<Id> {
  const node = (id: string, kind: string, label: string, config = {}) => ({ id, kind, label, position: { x: 0, y: 0 }, config });
  const graph = {
    nodes: [node('start', 'start', 'Start'), node('work', 'agent', 'Build', { agentSlug, instruction: 'Do it' }), node('end', 'end', 'End')],
    edges: [
      { id: 'a', source: 'start', target: 'work' },
      { id: 'b', source: 'work', target: 'end' },
    ],
  };
  const send = async <T>(url: string, payload: object) => (await t.app.inject({ method: 'POST', url, headers: t.bearer(starter.token), payload })).json() as T;
  const { workflow } = await send<{ workflow: { id: Id } }>('/api/workflows', { name: `Delivery ${agentSlug}`, graph });
  const { run } = await send<{ run: { id: Id } }>(`/api/workflows/${workflow.id}/runs`, {});
  await settledRun(run.id, 'blocked');
  return run.id;
}

const lastStep = (run: WorkflowRun) => run.steps.filter((s) => s.nodeId === 'work').sort((a, b) => b.attempt - a.attempt)[0]!;

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows', 'dashboard'] });
  t.services.provide('agents', agents as unknown as AgentsService);
  const person = async (name: string): Promise<Person> => {
    const session = await t.login(`${name}@example.com`, name);
    return { token: session.token, id: session.user.id };
  };
  admin = await person('admin');
  starter = await person('starter');
  outsider = await person('outsider');
  executor = await person('executor');
  orgId = (await t.identity.listOrgs(admin.id))[0]!.id;
  for (const b of BLOCKS) agents.add({ ...agentFixture(orgId, b.fix), provider: 'codex' }, (_o, call) => (call === 0 ? { error: b.error } : { result: 'ok' }));
});

afterAll(() => t.close());

describe('a step blocked on the payer (PLQ-903)', () => {
  it.each(BLOCKS)('$payerBlocked / $fix: only the payer gets it, the log names the reason, a retry clears it', async (b) => {
    const runId = await startedRun(b.fix);
    const [decision, ...more] = await blockedFor(starter, runId);
    expect(more).toEqual([]);
    expect(decision).toMatchObject({
      title: b.title,
      from: `Delivery ${b.fix}`,
      link: `/workflows/runs/${runId}?gate=work`,
      ref: { nodeId: 'work', fix: b.fix, canHandOff: 'true', handoffTitle: `Delivery ${b.fix}: Build` },
    });
    expect(decision!.detail).toBeTruthy();
    for (const other of [admin, outsider, executor]) expect(await blockedFor(other, runId)).toEqual([]);

    const step = lastStep((await t.services.workflows.getRun(runId))!);
    expect(step.output).toMatchObject({ payerBlocked: b.payerBlocked, payerProvider: 'codex', error: b.error });
    expect(step.log).toContain(`The step waits: ${b.log}`);

    expect((await retry(runId, starter)).statusCode).toBe(200);
    await settledRun(runId, 'succeeded');
    expect(await blockedFor(starter, runId)).toEqual([]);
    expect((await retry(runId, starter)).statusCode).toBe(409);
  });

  it('only the payer tries again, not an admin or another member (D9, D170)', async () => {
    agents.add(agentFixture(orgId, 'always-limited'), () => ({ error: 'The Claude usage limit is used up' }));
    const runId = await startedRun('always-limited');
    for (const other of [admin, outsider]) expect((await retry(runId, other)).statusCode).toBe(403);
    expect(agents.callsFor('always-limited')).toHaveLength(1);
    expect((await retry(runId, starter)).statusCode).toBe(200);
    await waitUntil(async () => lastStep(await settledRun(runId, 'blocked')).attempt === 2);
    expect(await blockedFor(starter, runId)).toHaveLength(1);
  });

  it('a step blocked on the executor waits for the executor, who cannot hand it off again', async () => {
    agents.add(agentFixture(orgId, 'limited-for-all'), () => ({ error: 'The Claude usage limit is used up' }));
    const runId = await startedRun('limited-for-all');
    await t.services.workflows.handoffStep({ runId, nodeId: 'work', executorUserId: executor.id, actingUserId: starter.id });
    await waitUntil(async () => lastStep(await settledRun(runId, 'blocked')).attempt === 2);
    expect(await blockedFor(starter, runId)).toEqual([]);
    expect(await blockedFor(executor, runId)).toMatchObject([{ ref: { canHandOff: 'false' } }]);
    expect((await retry(runId, starter)).statusCode).toBe(403);
    expect((await retry(runId, executor)).statusCode).toBe(200);
  });

  it('leaves the list and the Inbox when the run is cancelled', async () => {
    agents.add(agentFixture(orgId, 'cancelled'), () => ({ error: 'The Claude usage limit is used up' }));
    const runId = await startedRun('cancelled');
    const inInbox = async () => (await get<InboxResponse>('/api/dashboard/inbox?filter=needs_action', starter)).items.some((i) => i.ref?.['runId'] === runId);
    expect(await inInbox()).toBe(true);
    expect((await post(`/api/workflows/runs/${runId}/cancel`, starter)).statusCode).toBe(200);
    expect(await blockedFor(starter, runId)).toEqual([]);
    expect(await inInbox()).toBe(false);
  });
});
