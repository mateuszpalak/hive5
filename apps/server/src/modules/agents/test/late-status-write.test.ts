import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentRunContext, AuthTokenResponse, Id, Runner, RunnerSink } from '@hive/contracts';
import { installFakeDevices, type FakeDevices } from '../../../../test/fake-device.ts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { openPauseOf } from '../limit-pause.ts';
import type { AgentDetails } from '../types.ts';

type Step = 'insertApproval' | 'writeBlocked' | 'writeRunning' | 'finishStatusLine';

interface Gate {
  reached: Promise<void>;
  open(): void;
}

const gates = vi.hoisted(() => new Map<string, () => Promise<void>>());

async function pass(step: Step): Promise<void> {
  const wait = gates.get(step);
  gates.delete(step);
  await wait?.();
}

function hold(step: Step): Gate {
  const reached = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<void>();
  gates.set(step, () => {
    reached.resolve();
    return opened.promise;
  });
  return { reached: reached.promise, open: () => opened.resolve() };
}

vi.mock('../repo.ts', async (original) => {
  const actual = await original<typeof import('../repo.ts')>();
  return {
    ...actual,
    insertApproval: async (...args: Parameters<typeof actual.insertApproval>) => {
      await pass('insertApproval');
      return actual.insertApproval(...args);
    },
    updateRun: async (...args: Parameters<typeof actual.updateRun>) => {
      if (args[2].status === 'blocked') await pass('writeBlocked');
      if (args[2].status === 'running') await pass('writeRunning');
      return actual.updateRun(...args);
    },
    clearRunStatusLine: async (...args: Parameters<typeof actual.clearRunStatusLine>) => {
      await pass('finishStatusLine');
      return actual.clearRunStatusLine(...args);
    },
  };
});

let t: TestApp;
let devices: FakeDevices;
let owner: AuthTokenResponse;
let agent: AgentDetails;
let users = 0;
const sinks = new Map<Id, RunnerSink>();

const giveUnwantedWritesTime = () => new Promise((resolve) => setTimeout(resolve, 150));
const runStatus = async (runId: Id) => (await t.db<{ status: string }[]>`SELECT status FROM agent_runs WHERE id = ${runId}`)[0]!.status;
const agentStatus = async () => (await t.db<{ status: string }[]>`SELECT status FROM agents WHERE id = ${agent.id}`)[0]!.status;
const approvalStatuses = async (runId: Id) => (await t.db<{ status: string }[]>`SELECT status FROM agent_approvals WHERE run_id = ${runId}`).map((a) => a.status);
const reaches = (runId: Id, status: string) => waitUntil(async () => (await runStatus(runId)) === status, { timeoutMs: 4000, message: `run ${status}` });
const ask = (runId: Id) => sinks.get(runId)!.approval!({ requestId: crypto.randomUUID(), tool: 'Bash', input: { command: 'ls' }, title: 'Run command' });
const finishes = (runId: Id) => t.bus.waitFor('agent.run.finished', (e) => e.runId === runId, 10_000);
const startsEnding = (runId: Id) => t.bus.waitFor('agent.run.event', (e) => e.runId === runId && e.event.type === 'done', 10_000);
const succeed = (runId: Id) => sinks.get(runId)!.done({ status: 'succeeded', result: 'Done', error: null });

async function startRun(context: AgentRunContext = {}): Promise<Id> {
  owner = await t.login(`late${++users}@example.com`, `Late ${users}`);
  const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: t.bearer(owner.token), payload: { name: `Late ${users}`, permissions: 'ask_first' } });
  agent = (res.json() as { agent: AgentDetails }).agent;
  const device = devices.add(owner.user.id, agent.orgId).id;
  const { runId } = await t.services.agents.runAgent(agent.id, { prompt: 'go', actingUserId: owner.user.id, runnerTarget: `device:${device}`, context });
  await waitUntil(() => sinks.has(runId));
  return runId;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['agents'] });
  devices = installFakeDevices(t, { autoDevice: false });
  t.services.get('runners').deviceRunner = (deviceId): Runner => ({
    id: `device:${deviceId}`,
    kind: 'device',
    isAvailable: () => true,
    start: async (job, sink) => {
      sinks.set(job.runId, sink);
      return { steer: async () => {}, interrupt: async () => {} };
    },
  });
});

afterEach(() => gates.clear());

afterAll(async () => {
  await t?.close();
  await devices?.cleanup();
});

describe('status writes of a run that is ending (PLQ-930)', () => {
  it('keeps the final status when the write of an open approval lands after it', async () => {
    const runId = await startRun();
    const lateWrite = hold('writeBlocked');
    const answer = ask(runId);
    await lateWrite.reached;
    const ending = startsEnding(runId);
    const finished = finishes(runId);
    succeed(runId);
    await ending;
    lateWrite.open();
    await Promise.all([answer, finished]);
    await giveUnwantedWritesTime();
    expect(await runStatus(runId)).toBe('succeeded');
    expect(await agentStatus()).toBe('done');
    expect(await approvalStatuses(runId)).toEqual(['cancelled']);
  });

  it('keeps the final status when an approval settles after it is stored and before the run is announced as finished', async () => {
    const runId = await startRun();
    const insert = hold('insertApproval');
    const ending = hold('finishStatusLine');
    const answer = ask(runId);
    await insert.reached;
    succeed(runId);
    await ending.reached;
    expect(await runStatus(runId)).toBe('succeeded');
    const finished = finishes(runId);
    insert.open();
    expect(await answer).toMatchObject({ decision: 'deny', message: 'Run interrupted' });
    ending.open();
    await finished;
    await giveUnwantedWritesTime();
    expect(await runStatus(runId)).toBe('succeeded');
    expect(await agentStatus()).toBe('done');
    expect(await approvalStatuses(runId)).toEqual(['cancelled']);
  });

  it('refuses an approval whose row is stored after the run finished', async () => {
    const runId = await startRun();
    const insert = hold('insertApproval');
    const finished = finishes(runId);
    const requested = vi.fn();
    t.bus.on('agent.approval.requested', requested);
    const answer = ask(runId);
    await insert.reached;
    succeed(runId);
    await finished;
    await t.bus.idle();
    insert.open();
    expect(await answer).toMatchObject({ decision: 'deny' });
    await giveUnwantedWritesTime();
    expect(await runStatus(runId)).toBe('succeeded');
    expect(await agentStatus()).toBe('done');
    expect(await approvalStatuses(runId)).toEqual(['cancelled']);
    expect(requested).not.toHaveBeenCalled();
  });

  it('finishes a run once when it ends twice at the same time', async () => {
    const runId = await startRun();
    const announced = vi.fn();
    t.bus.on('agent.run.finished', announced);
    const finished = finishes(runId);
    const ending = hold('finishStatusLine');
    succeed(runId);
    await ending.reached;
    sinks.get(runId)!.done({ status: 'failed', result: null, error: 'too late' });
    await giveUnwantedWritesTime();
    ending.open();
    await finished;
    await giveUnwantedWritesTime();
    expect(await runStatus(runId)).toBe('succeeded');
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it('leaves a run parked by a restart blocked when an approval settles after the pause', async () => {
    const runId = await startRun();
    const insert = hold('insertApproval');
    const answer = ask(runId);
    await insert.reached;
    sinks.get(runId)!.done({ status: 'failed', result: null, error: 'restart', interrupted: 'restart' });
    await waitUntil(() => openPauseOf(t.db, runId));
    insert.open();
    expect(await answer).toMatchObject({ decision: 'deny' });
    await reaches(runId, 'blocked');
    await giveUnwantedWritesTime();
    expect(await runStatus(runId)).toBe('blocked');
    expect(await approvalStatuses(runId)).toEqual(['cancelled']);

    sinks.delete(runId);
    const pause = (await openPauseOf(t.db, runId))!;
    const resumed = await t.app.inject({ method: 'POST', url: `/api/agents/limit-pauses/${pause.id}/decide`, headers: t.bearer(owner.token), payload: { action: 'continue' } });
    expect(resumed.statusCode).toBe(200);
    await waitUntil(() => sinks.has(runId));
    await reaches(runId, 'running');
    succeed(runId);
    await reaches(runId, 'succeeded');
  });

  it('leaves a parked run blocked when the write of an answered approval is still on its way', async () => {
    const runId = await startRun();
    const lateWrite = hold('writeRunning');
    const answer = ask(runId);
    await reaches(runId, 'blocked');
    const [open] = await waitUntil(async () => {
      const rows = await t.db<{ id: Id }[]>`SELECT id FROM agent_approvals WHERE run_id = ${runId} AND status = 'pending'`;
      return rows.length > 0 && rows;
    });
    await t.bus.idle();
    const decided = t.app.inject({ method: 'POST', url: `/api/agents/approvals/${open!.id}`, headers: t.bearer(owner.token), payload: { decision: 'approve' } });
    await lateWrite.reached;
    sinks.get(runId)!.done({ status: 'failed', result: null, error: 'restart', interrupted: 'restart' });
    await giveUnwantedWritesTime();
    lateWrite.open();
    await Promise.all([decided, answer]);
    await waitUntil(() => openPauseOf(t.db, runId));
    await reaches(runId, 'blocked');
    await giveUnwantedWritesTime();
    expect(await runStatus(runId)).toBe('blocked');
  });
});
