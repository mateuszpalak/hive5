import { rm } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthTokenResponse, Id, RunPlan } from '@hive/contracts';
import { installFakeDevices } from '../../../../test/fake-device.ts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { recordRefusal } from '../refuse-and-continue.ts';
import * as repo from '../repo.ts';

type Step = 'decideApproval' | 'storeSession' | 'planStored';

const gates = vi.hoisted(() => new Map<string, () => Promise<void>>());

async function pass(step: Step): Promise<void> {
  const wait = gates.get(step);
  gates.delete(step);
  await wait?.();
}

function hold(step: Step): { reached: Promise<void>; open(): void } {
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
    decideApprovalRow: async (...args: Parameters<typeof actual.decideApprovalRow>) => {
      await pass('decideApproval');
      return actual.decideApprovalRow(...args);
    },
    updateRun: async (...args: Parameters<typeof actual.updateRun>) => {
      if (args[2].providerSessionId) await pass('storeSession');
      return actual.updateRun(...args);
    },
  };
});

vi.mock('../plans.ts', async (original) => {
  const actual = await original<typeof import('../plans.ts')>();
  return {
    ...actual,
    createPlan: async (...args: Parameters<typeof actual.createPlan>) => {
      const plan = await actual.createPlan(...args);
      await pass('planStored');
      return plan;
    },
  };
});

let t: TestApp;
let pluginsDir: string;
let owner: AuthTokenResponse;
let agentId: Id;
const announced: RunPlan[] = [];
const notices: string[] = [];

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
const post = (url: string, payload: object = {}) => t.app.inject({ method: 'POST', url, headers: t.bearer(owner.token), payload });
const runStatus = async (runId: Id) => (await t.db<{ status: string }[]>`SELECT status FROM agent_runs WHERE id = ${runId}`)[0]!.status;
const planStatuses = async (runId: Id) => (await t.db<{ status: string }[]>`SELECT status FROM agent_run_plans WHERE run_id = ${runId} ORDER BY version`).map((p) => p.status);
const approvalsOf = (runId: Id) => t.db<{ id: Id; status: string; decidedBy: Id | null }[]>`SELECT id, status, decided_by FROM agent_approvals WHERE run_id = ${runId} ORDER BY created_at`;
const waitingPlan = (runId: Id, version = 1) =>
  waitUntil(async () => (await t.db<{ id: Id }[]>`SELECT id FROM agent_run_plans WHERE run_id = ${runId} AND version = ${version} AND status = 'pending'`)[0], { message: `plan version ${version}` });
const startPlan = () => t.services.agents.runAgent(agentId, { prompt: 'plan the change', actingUserId: owner.user.id, context: { planFirst: true } });
const decide = (planId: Id, body: object) => post(`/api/agents/plans/${planId}/decide`, { version: 1, ...body });

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  installFakeDevices(t);
  t.bus.on('agent.plan.changed', ({ plan }) => void announced.push(plan));
  t.bus.on('notification', ({ notification }) => void notices.push(notification.kind));
  owner = await t.login('order@example.com', 'Order');
  agentId = ((await post('/api/agents', { name: 'Order', permissions: 'ask_first' })).json() as { agent: { id: Id } }).agent.id;
});

beforeEach(() => {
  fakeState().connected = true;
  announced.length = 0;
  notices.length = 0;
});

afterEach(() => gates.clear());

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('order of the approval and plan writes a client can read (PLQ-657)', () => {
  it('never shows the call allowed once by "Approve and finish" as waiting for a person', async () => {
    const call = { tool: 'Bash', input: { command: 'npm run seed' }, title: 'Run command: npm run seed' };
    const first = await t.services.agents.runAgent(agentId, { prompt: `calls:${JSON.stringify([call])}`, actingUserId: owner.user.id });
    const [asked] = await waitUntil(async () => {
      const rows = await approvalsOf(first.runId);
      return rows.length > 0 && rows;
    });
    expect((await post(`/api/agents/approvals/${asked!.id}`, { decision: 'reject' })).statusCode).toBe(200);
    await first.done;
    const refusal = await recordRefusal(t.db, (await repo.getApproval(t.db, asked!.id))!, 0);

    const decision = hold('decideApproval');
    const finish = await post(`/api/agents/tool-refusals/${refusal.id}/finish`, { requestId: 'click-order-1' });
    expect(finish.statusCode).toBe(200);
    const { runId } = finish.json() as { runId: Id };
    await decision.reached;
    expect(await approvalsOf(runId)).toEqual([]);
    decision.open();
    const [allowed] = await waitUntil(async () => {
      const rows = await approvalsOf(runId);
      return rows.length > 0 && rows;
    });
    expect(allowed).toMatchObject({ status: 'approved', decidedBy: owner.user.id });
    await post(`/api/agents/runs/${runId}/cancel`);
  });

  it.each([
    { action: 'revise', feedback: 'Add tests' },
    { action: 'reject', reason: 'Not now' },
  ])('accepts "$action" from the moment the plan can be read', async (decision) => {
    const stored = hold('planStored');
    const run = await startPlan();
    await stored.reached;
    expect(await planStatuses(run.runId)).toEqual([]);
    expect(await runStatus(run.runId)).toBe('running');
    stored.open();
    const plan = await waitingPlan(run.runId);
    expect(await runStatus(run.runId)).toBe('blocked');
    expect((await decide(plan.id, decision)).statusCode).toBe(200);
    if (decision.action === 'revise') await decide((await waitingPlan(run.runId, 2)).id, { action: 'reject', version: 2 });
    expect((await run.done).status).toBe('cancelled');
    expect(await planStatuses(run.runId)).toEqual(decision.action === 'revise' ? ['revision_requested', 'rejected'] : ['rejected']);
  });

  it('stores no plan when the run ended before it was parked', async () => {
    const session = hold('storeSession');
    const run = await startPlan();
    await session.reached;
    expect((await post(`/api/agents/runs/${run.runId}/cancel`)).statusCode).toBeLessThan(300);
    expect((await run.done).status).toBe('cancelled');
    session.open();
    await settle();
    expect(await runStatus(run.runId)).toBe('cancelled');
    expect(await planStatuses(run.runId)).toEqual([]);
    expect(announced).toEqual([]);
    expect(notices).not.toContain('approval');
  });

  it('cancels the plan and asks nobody when the run ends while it is being parked', async () => {
    const stored = hold('planStored');
    const run = await startPlan();
    await stored.reached;
    const cancelled = post(`/api/agents/runs/${run.runId}/cancel`);
    await settle();
    stored.open();
    expect((await cancelled).statusCode).toBeLessThan(300);
    expect((await run.done).status).toBe('cancelled');
    await settle();
    expect(await planStatuses(run.runId)).toEqual(['cancelled']);
    expect(announced.map((p) => p.status)).toEqual(['cancelled']);
    expect(notices).not.toContain('approval');
  });

  it('does not reopen a plan whose run ended while it was being decided', async () => {
    const run = await startPlan();
    const plan = await waitingPlan(run.runId);
    await t.bus.idle();
    await t.db`UPDATE agent_runs SET status = 'cancelled' WHERE id = ${run.runId}`;
    expect((await decide(plan.id, { action: 'approve' })).statusCode).toBe(409);
    expect(await planStatuses(run.runId)).toEqual(['cancelled']);
    expect(announced.at(-1)).toMatchObject({ id: plan.id, status: 'cancelled' });
  });
});
