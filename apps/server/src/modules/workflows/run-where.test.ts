import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentsService, ChatService, HiveNotification, Id, TasksService, WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeKind } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeTasks } from './test-fakes.ts';
import type { WorkflowRunView } from './types.ts';

/**
 * PLQ-574 (D60, b2 with b1, a1): event / schedule / webhook starts run on the author's device chosen
 * in "Where to run", only with a working sandbox and the network restriction, still without owner
 * authority (D5). Without one: wait up to 24 h (missed schedule occurrences fold into one), then
 * blocked with a Notice Island entry for the author. Devices are fakes (FakeRunners): sandboxed,
 * unsandboxed and offline; the agent never runs anywhere real (FakeAgents).
 */

let t: TestApp;
let author: { token: string; id: Id };
let other: { token: string; id: Id };
let orgId: Id;
const agents = new FakeAgents();
const runners = new FakeRunners();
const notifications: { users: Id[]; n: HiveNotification }[] = [];

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target });
const graph = (slug: string, config: WorkflowNode['config'] = {}): WorkflowGraph => ({
  nodes: [n('start', 'start'), n('work', 'agent', { agentSlug: slug, instruction: 'Do it', ...config }), n('end', 'end')],
  edges: [e('start', 'work'), e('work', 'end')],
});

const engine = () => workflowsInternals.get(t.services)!.engine;

async function createWorkflow(g: WorkflowGraph, token = author.token): Promise<Id> {
  const res = await t.app.inject({ method: 'POST', url: '/api/workflows', headers: t.bearer(token), payload: { name: `W ${crypto.randomUUID().slice(0, 6)}`, graph: g } });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { workflow: { id: Id } }).workflow.id;
}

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

const work = (run: WorkflowRunView) => run.steps.filter((s) => s.nodeId === 'work').sort((a, b) => b.attempt - a.attempt)[0]!;
const hold = (run: WorkflowRunView) => (work(run).output ?? {})['runnerHold'] as Record<string, unknown> | undefined;
const blocked = (r: WorkflowRunView) => r.status === 'blocked';
/** the run as `GET /api/workflows/runs` lists it (no steps there) */
const listed = async (runId: Id) =>
  ((await t.app.inject({ method: 'GET', url: '/api/workflows/runs?status=blocked', headers: t.bearer(author.token) })).json() as { runs: WorkflowRunView[] }).runs.find((r) => r.id === runId);
const succeeded = (r: WorkflowRunView) => r.status === 'succeeded';

/** a webhook start, as an automation passes it (the author pays, no owner authority) */
const webhookStart = (workflowId: Id) =>
  t.services.workflows.startRun({ workflowId, orgId, startedBy: { kind: 'system' }, provenance: { kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false } });

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  t.services.provide('tasks', new FakeTasks(t.bus) as unknown as TasksService);
  t.services.provide('runners', runners.service());
  t.bus.on('notification', ({ notification }, meta) => {
    const audience = meta.audience;
    notifications.push({ users: audience && !Array.isArray(audience) && 'users' in audience ? (audience.users ?? []) : [], n: notification });
  });
  const a = await t.login('author@example.com', 'Ada');
  author = { token: a.token, id: a.user.id };
  const b = await t.login('other@example.com', 'Olek');
  other = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(author.id))[0]!.id;
  for (const slug of ['sandboxed', 'unsandboxed', 'noproxy', 'offline', 'chosen', 'schedule', 'expiry', 'handoff', 'manual', 'decision', 'setting'])
    agents.add(agentFixture(orgId, slug), () => ({ result: 'ok' }));
});

afterAll(() => t?.close());

beforeEach(() => {
  runners.clear();
  notifications.length = 0;
});

describe('where unattended workflow steps run (PLQ-574, D60)', () => {
  it('a sandboxed online device of the author runs the step; still no owner authority (D5)', async () => {
    const device = runners.add(author.id, orgId);
    const run = await waitFor((await webhookStart(await createWorkflow(graph('sandboxed')))).id, succeeded);
    const call = agents.callsFor('sandboxed').at(-1)!.options;
    expect(call.runnerTarget).toBe(`device:${device.id}`);
    expect(call.actingUserId).toBe(author.id);
    expect(call.context?.provenance).toMatchObject({ onBehalfOfOwner: false });
    expect(work(run).log).toContain("Automatic start: the agent runs on the author's device");
  });

  it('b1: a device without a sandbox (or without the network restriction) never takes it: blocked, the author is told', async () => {
    runners.add(author.id, orgId, { sandboxKind: 'none' });
    const run = await waitFor((await webhookStart(await createWorkflow(graph('unsandboxed')))).id, blocked);
    expect(hold(run)).toEqual({ state: 'blocked', reason: 'needs_sandbox', deviceId: null });
    expect(agents.callsFor('unsandboxed')).toHaveLength(0);
    const told = notifications.find((x) => x.users.includes(author.id) && x.n.link === `/workflows/runs/${run.id}`);
    expect(told?.n.kind).toBe('approval');

    runners.clear();
    runners.add(author.id, orgId, { networkRestriction: false });
    const run2 = await waitFor((await webhookStart(await createWorkflow(graph('noproxy')))).id, blocked);
    expect(hold(run2)).toMatchObject({ state: 'blocked', reason: 'needs_network_restriction' });
    expect(agents.callsFor('noproxy')).toHaveLength(0);
  });

  it('no device at all: blocked at once (a1), never the server', async () => {
    const run = await waitFor((await webhookStart(await createWorkflow(graph('sandboxed')))).id, blocked);
    expect(hold(run)).toMatchObject({ state: 'blocked', reason: 'no_device' });
    // PLQ-578 (D15): nobody has to decide anything, so the run chip is not "Waiting for a decision"
    expect(run.deviceHold).toBe('blocked');
    expect((await listed(run.id))?.deviceHold).toBe('blocked');
  });

  it('offline: the step waits up to 24 h and starts on the device once it is online', async () => {
    const device = runners.add(author.id, orgId, { online: false });
    const before = Date.now();
    const started = await webhookStart(await createWorkflow(graph('offline')));
    let run = await waitFor(started.id, blocked);
    const h = hold(run)!;
    expect(h).toMatchObject({ state: 'waiting', deviceId: device.id, anyDevice: true });
    const deadline = new Date(String(h['deadline'])).getTime();
    expect(deadline - before).toBeGreaterThanOrEqual(24 * 3600_000 - 1000);
    expect(deadline - before).toBeLessThanOrEqual(24 * 3600_000 + 5000);
    expect(agents.callsFor('offline')).toHaveLength(0);
    // a waiting step tells nobody yet (only blocked does)
    expect(notifications.filter((x) => x.n.link === `/workflows/runs/${run.id}`)).toHaveLength(0);
    expect(run.deviceHold).toBe('waiting');
    expect((await listed(run.id))?.deviceHold).toBe('waiting');

    await runners.online(t.bus, device.id);
    run = await waitFor(started.id, succeeded);
    expect(agents.callsFor('offline').at(-1)!.options.runnerTarget).toBe(`device:${device.id}`);
    expect(run.deviceHold ?? null).toBeNull();
  });

  it('a device that comes online without a sandbox does not take the waiting step', async () => {
    const device = runners.add(author.id, orgId, { online: false });
    const started = await webhookStart(await createWorkflow(graph('offline')));
    await waitFor(started.id, (r) => hold(r)?.['state'] === 'waiting');
    const calls = agents.callsFor('offline').length;
    await runners.online(t.bus, device.id, { sandboxKind: 'none' });
    const run = await waitFor(started.id, (r) => hold(r)?.['state'] === 'blocked');
    expect(hold(run)).toMatchObject({ state: 'blocked', reason: 'needs_sandbox' });
    expect(agents.callsFor('offline')).toHaveLength(calls);
  });

  it('"Where to run": a chosen device of the author is waited for even when another one is online; only the author or an admin sets it, only to the author\'s device', async () => {
    const chosen = runners.add(author.id, orgId, { online: false });
    runners.add(author.id, orgId);
    const foreign = runners.add(other.id, orgId);
    const id = await createWorkflow(graph('chosen'));
    const put = (token: string, runWhere: string | null) => t.app.inject({ method: 'PUT', url: `/api/workflows/${id}/run-where`, headers: t.bearer(token), payload: { runWhere } });
    expect((await put(other.token, `device:${chosen.id}`)).statusCode).toBe(403);
    const notMine = await put(author.token, `device:${foreign.id}`);
    expect(notMine.statusCode).toBe(400);
    expect(notMine.json().error.key).toBe('runWhereDeviceNotAuthor');
    expect((await put(author.token, 'nonsense')).statusCode).toBe(400);
    const ok = await put(author.token, `device:${chosen.id}`);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().workflow.runWhere).toBe(`device:${chosen.id}`);

    const started = await webhookStart(id);
    await waitFor(started.id, (r) => hold(r)?.['state'] === 'waiting');
    expect(hold((await t.services.workflows.getRun(started.id)) as WorkflowRunView)).toMatchObject({ deviceId: chosen.id, anyDevice: false });
    await runners.online(t.bus, chosen.id);
    await waitFor(started.id, succeeded);
    expect(agents.callsFor('chosen').at(-1)!.options.runnerTarget).toBe(`device:${chosen.id}`);
    // "any of mine" again
    expect((await put(author.token, null)).json().workflow.runWhere).toBeNull();
  });

  it('missed schedule occurrences fold into the run that waits for the device', async () => {
    const device = runners.add(author.id, orgId, { online: false });
    const id = await createWorkflow(graph('schedule'));
    const tick = () =>
      t.services.workflows.startRun({ workflowId: id, orgId, startedBy: { kind: 'user', id: author.id }, provenance: { kind: 'schedule', sourceId: 'automation:a1', onBehalfOfOwner: true } });
    const first = await tick();
    await waitFor(first.id, (r) => hold(r)?.['state'] === 'waiting');
    const second = await tick();
    const third = await tick();
    expect(second.id).toBe(first.id);
    expect(third.id).toBe(first.id);
    const run = (await t.services.workflows.getRun(first.id)) as WorkflowRunView;
    expect(hold(run)).toMatchObject({ state: 'waiting', coalesced: 2 });
    // another schedule source is not folded
    const elsewhere = await t.services.workflows.startRun({
      workflowId: id,
      orgId,
      startedBy: { kind: 'system' },
      provenance: { kind: 'schedule', sourceId: 'automation:b2', onBehalfOfOwner: false },
    });
    expect(elsewhere.id).not.toBe(first.id);
    await runners.online(t.bus, device.id);
    await waitFor(first.id, succeeded);
    await waitFor(elsewhere.id, succeeded);
    // the folded occurrences ran once (one run per source)
    expect(agents.callsFor('schedule').filter((c) => c.options.context?.workflowRunId === first.id)).toHaveLength(1);
  });

  it('after 24 h the wait ends blocked (timeout), the author is told; "Try again" restarts it', async () => {
    const device = runners.add(author.id, orgId, { online: false });
    const started = await webhookStart(await createWorkflow(graph('expiry')));
    await waitFor(started.id, (r) => hold(r)?.['state'] === 'waiting');
    expect(await engine().expireRunnerHolds(new Date(Date.now() + 60_000))).toBe(0);
    expect(await engine().expireRunnerHolds(new Date(Date.now() + 25 * 3600_000))).toBeGreaterThanOrEqual(1);
    let run = await waitFor(started.id, (r) => hold(r)?.['state'] === 'blocked');
    expect(hold(run)).toMatchObject({ state: 'blocked', reason: 'timeout' });
    expect(notifications.some((x) => x.users.includes(author.id) && x.n.link === `/workflows/runs/${started.id}` && x.n.kind === 'approval')).toBe(true);
    // the device coming online later does not start a blocked step by itself
    await runners.online(t.bus, device.id);
    run = await waitFor(started.id, blocked);
    expect(agents.callsFor('expiry')).toHaveLength(0);
    // another person may not retry; the author may
    const retry = (token: string) => t.app.inject({ method: 'POST', url: `/api/workflows/runs/${started.id}/steps/work/retry-runner`, headers: t.bearer(token) });
    expect((await retry(other.token)).statusCode).toBe(403);
    expect((await retry(author.token)).statusCode).toBe(200);
    await waitFor(started.id, succeeded);
    expect(agents.callsFor('expiry').at(-1)!.options.runnerTarget).toBe(`device:${device.id}`);
    expect((await retry(author.token)).statusCode).toBe(409);
  });

  it('a waiting step can be handed off right away (a1)', async () => {
    runners.add(author.id, orgId, { online: false });
    const started = await webhookStart(await createWorkflow(graph('handoff')));
    await waitFor(started.id, (r) => hold(r)?.['state'] === 'waiting');
    await t.services.workflows.handoffStep!({ runId: started.id, nodeId: 'work', executorUserId: other.id, runnerTarget: 'my-device', actingUserId: author.id });
    await waitFor(started.id, succeeded);
    expect(agents.callsFor('handoff').at(-1)!.options).toMatchObject({ executorUserId: other.id, runnerTarget: 'my-device' });
  });

  it('a start by hand with the owner authority ignores the step runner (D65): the preferred device decides', async () => {
    runners.add(author.id, orgId, { sandboxKind: 'none' });
    const id = await createWorkflow(graph('manual', { runner: 'my-device' }));
    const res = await t.app.inject({ method: 'POST', url: `/api/workflows/${id}/runs`, headers: t.bearer(author.token), payload: {} });
    expect(res.statusCode, res.body).toBe(201);
    await waitFor((res.json() as { run: { id: Id } }).run.id, succeeded);
    expect(agents.callsFor('manual').at(-1)!.options.runnerTarget).toBeUndefined();
  });

  it("a decision point without the author's device waits for a person instead of asking the agent", async () => {
    const g: WorkflowGraph = {
      nodes: [n('start', 'start'), n('pick', 'decision', { question: 'Which?', agentSlug: 'decision' }), n('a', 'end'), n('b', 'end')],
      edges: [e('start', 'pick'), { ...e('pick', 'a'), label: 'A' }, { ...e('pick', 'b'), label: 'B' }],
    };
    const started = await webhookStart(await createWorkflow(g));
    const run = await waitFor(started.id, blocked);
    const pick = run.steps.find((s) => s.nodeId === 'pick')!;
    expect(pick.output).toMatchObject({ waiting: true, runnerHold: { state: 'blocked', reason: 'no_device' } });
    expect(agents.callsFor('decision')).toHaveLength(0);
  });
});
