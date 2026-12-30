import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { agentWorkResponseSchema, type AgentWorkItem, type AuthTokenResponse, type Id, type RunStatus } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';
import type { AgentDetails } from '../types.ts';

let t: TestApp;
let owner: AuthTokenResponse;
let ala: AuthTokenResponse;
let bob: AuthTokenResponse;
let orgId: Id;
let pluginsDir: string;
let agent: AgentDetails;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<T> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  if (res.statusCode >= 300) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body}`);
  return (res.body ? res.json() : undefined) as T;
}

interface RunInput {
  prompt?: string;
  acting: Id;
  executor?: Id;
  status?: RunStatus;
  context?: Record<string, unknown>;
  error?: string;
  waitReason?: 'offline' | 'busy';
  startedMinutesAgo?: number;
  finishedHoursAgo?: number;
}

async function insertRun(input: RunInput): Promise<Id> {
  const status = input.status ?? 'running';
  const startedAt = new Date(Date.now() - (input.startedMinutesAgo ?? 5) * 60_000 - (input.finishedHoursAgo ?? 0) * 3_600_000);
  const finishedAt = status === 'failed' || status === 'succeeded' ? new Date(Date.now() - (input.finishedHoursAgo ?? 0) * 3_600_000) : null;
  const [row] = await t.db<{ id: Id }[]>`
    INSERT INTO agent_runs (agent_id, org_id, acting_user_id, executor_user_id, status, prompt, context, provider, runner, runtime, error, runner_wait_reason, started_at, finished_at)
    VALUES (${agent.id}, ${orgId}, ${input.acting}, ${input.executor ?? null}, ${status}, ${input.prompt ?? 'Secret plan of the merger'}, ${t.db.json((input.context ?? { taskId: crypto.randomUUID() }) as never)},
      'claude', 'my-device', 'device', ${input.error ?? null}, ${input.waitReason ?? null}, ${startedAt}, ${finishedAt})
    RETURNING id`;
  return row!.id;
}

const pause = (runId: Id, payerId: Id, reason: string, resumeAt: Date | null = null) => t.db`
  INSERT INTO agent_run_pauses (run_id, org_id, agent_id, payer_id, acting_user_id, window_id, window_label, used_percent, reason, status, resume_at)
  VALUES (${runId}, ${orgId}, ${agent.id}, ${payerId}, ${payerId}, 'five_hour', '5 h', 95, ${reason}, ${resumeAt ? 'scheduled' : 'pending'}, ${resumeAt})`;

const approval = (runId: Id, actingUserId: Id) => t.db`
  INSERT INTO agent_approvals (run_id, agent_id, org_id, acting_user_id, kind, title, detail, tool)
  VALUES (${runId}, ${agent.id}, ${orgId}, ${actingUserId}, 'tool', 'git push', '', 'Bash')`;

const workOf = async (who: AuthTokenResponse): Promise<AgentWorkItem[]> => agentWorkResponseSchema.parse(await api('GET', '/api/agents/work', who.token)).work;
const itemOf = async (who: AuthTokenResponse, runId: Id) => (await workOf(who)).find((w) => w.runId === runId);

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['chat', 'agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  owner = await t.login('owner@agent-work.test', 'Owner');
  ala = await t.login('ala@agent-work.test', 'Ala');
  bob = await t.login('bob@agent-work.test', 'Bob');
  orgId = (await t.identity.listOrgs(owner.user.id))[0]!.id;
  agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Builder', permissions: 'full' })).agent;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await t.db`DELETE FROM agent_runs WHERE org_id = ${orgId}`;
  await t.db`DELETE FROM agent_seen WHERE agent_id = ${agent.id}`;
});

describe('GET /api/agents/work: who is working, waiting or stuck (PLQ-916)', () => {
  it('names the task, the start and the payer of running work', async () => {
    const id = await insertRun({ acting: ala.user.id, executor: bob.user.id, context: { taskId: crypto.randomUUID(), runTitle: 'Fix  the\ncart' } });
    expect(await itemOf(ala, id)).toMatchObject({
      agentId: agent.id,
      state: 'working',
      reason: null,
      source: 'task',
      title: 'Fix the cart',
      waitsForMe: false,
      finishedAt: null,
      payer: { userId: bob.user.id, name: 'Bob', rule: 'handoff' },
    });
  });

  it('names the task of an older run that stored no title (PLQ-940)', async () => {
    const id = await insertRun({ acting: ala.user.id, context: { taskId: crypto.randomUUID() }, prompt: 'You were assigned the task SHOP-7: Fix the cart\n\n- Status: To do' });
    expect(await itemOf(ala, id)).toMatchObject({ title: 'Fix the cart' });
  });

  it('an approval waits for the person who decides it, not for everybody', async () => {
    const id = await insertRun({ acting: ala.user.id, executor: bob.user.id, status: 'blocked' });
    await approval(id, bob.user.id);
    expect(await itemOf(bob, id)).toMatchObject({ state: 'waiting', reason: 'approval', waitsForMe: true });
    expect(await itemOf(ala, id)).toMatchObject({ state: 'waiting', reason: 'approval', waitsForMe: false });
  });

  it('a plan and a question wait for the person who asked', async () => {
    const plan = await insertRun({ acting: ala.user.id, status: 'blocked' });
    await t.db`INSERT INTO agent_run_plans (run_id, org_id, agent_id, acting_user_id, version, markdown, source) VALUES (${plan}, ${orgId}, ${agent.id}, ${ala.user.id}, 1, '# Plan', 'submit_plan')`;
    const question = await insertRun({ acting: ala.user.id, status: 'blocked' });
    expect(await itemOf(ala, plan)).toMatchObject({ state: 'waiting', reason: 'plan', waitsForMe: true });
    expect(await itemOf(ala, question)).toMatchObject({ state: 'waiting', reason: 'question', waitsForMe: true });
  });

  it.each([
    ['limit', 'limit'],
    ['restart', 'restart'],
    ['flow_budget', 'flow_budget'],
  ])('a %s pause is stuck, not waiting', async (reason, expected) => {
    const id = await insertRun({ acting: ala.user.id, status: 'blocked' });
    await pause(id, ala.user.id, reason);
    expect(await itemOf(ala, id)).toMatchObject({ state: 'stuck', reason: expected, waitsForMe: false });
  });

  it('a scheduled pause says when it continues', async () => {
    const id = await insertRun({ acting: ala.user.id, status: 'blocked' });
    const at = new Date(Date.now() + 3_600_000);
    await pause(id, ala.user.id, 'limit', at);
    expect(Date.parse((await itemOf(ala, id))!.resumeAt!)).toBe(at.getTime());
    expect((await itemOf(bob, id))!.resumeAt).toBeNull();
  });

  it('no device online is stuck; a place in the queue of a device is work', async () => {
    const offline = await insertRun({ acting: ala.user.id, status: 'waiting_for_runner', waitReason: 'offline' });
    const queued = await insertRun({ acting: ala.user.id, status: 'waiting_for_runner', waitReason: 'busy' });
    expect(await itemOf(ala, offline)).toMatchObject({ state: 'stuck', reason: 'no_device' });
    expect(await itemOf(ala, queued)).toMatchObject({ state: 'working', reason: 'queued' });
  });

  it('a failure is stuck until the viewer opens the agent, the same person runs it again, or a day passes', async () => {
    const id = await insertRun({ acting: ala.user.id, status: 'failed', error: 'hit your limit' });
    expect(await itemOf(ala, id)).toMatchObject({ state: 'stuck', reason: 'limit' });
    await api('POST', `/api/agents/${agent.id}/seen`, ala.token);
    expect(await itemOf(ala, id)).toBeUndefined();
    expect(await itemOf(bob, id)).toMatchObject({ state: 'stuck', reason: 'failed' });

    await insertRun({ acting: owner.user.id, startedMinutesAgo: 1 });
    expect(await itemOf(bob, id)).toBeDefined();
    await insertRun({ acting: ala.user.id, startedMinutesAgo: 1, status: 'succeeded' });
    expect(await itemOf(bob, id)).toBeUndefined();

    const old = await insertRun({ acting: bob.user.id, status: 'failed', finishedHoursAgo: 25 });
    expect(await itemOf(bob, old)).toBeUndefined();
  });

  it('people outside the run see that it runs and who pays, never the task or why it stopped (D66)', async () => {
    const id = await insertRun({ acting: ala.user.id, status: 'blocked', context: { taskId: crypto.randomUUID(), runTitle: 'Merger' } });
    await pause(id, ala.user.id, 'limit');
    for (const outsider of [bob, owner]) {
      expect(await itemOf(outsider, id)).toMatchObject({ state: 'stuck', reason: null, title: null, source: 'task', payer: { name: 'Ala' } });
      expect(JSON.stringify(await workOf(outsider))).not.toMatch(/Merger|merger/);
    }
  });

  it('finished and stopped work and owner commands are not work', async () => {
    await insertRun({ acting: ala.user.id, status: 'succeeded' });
    await insertRun({ acting: ala.user.id, status: 'cancelled' });
    await insertRun({ acting: ala.user.id, context: { ownerCommand: 'stop' } });
    expect(await workOf(ala)).toEqual([]);
  });

  it('needs a signed-in member', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/agents/work' })).statusCode).toBe(401);
  });
});

describe('private work leaves no trace for the others, the admin and the agent owner included (D11)', () => {
  const channel = async (who: AuthTokenResponse, body: Record<string, unknown>) => (await api<{ channel: { id: Id } }>('POST', '/api/chat/channels', who.token, body)).channel.id;
  const dm = async (who: AuthTokenResponse, userIds: Id[], agentIds: Id[]) =>
    (await api<{ channel: { id: Id } }>('POST', '/api/chat/dms', who.token, { members: [...userIds.map((id) => ({ kind: 'user', id })), ...agentIds.map((id) => ({ kind: 'agent', id }))] })).channel
      .id;

  it.each(['running', 'blocked', 'waiting_for_runner', 'failed'] as const)('a %s run of a DM', async (status) => {
    const id = await insertRun({ acting: ala.user.id, status, context: { channelId: await dm(ala, [], [agent.id]) } });
    expect(await itemOf(ala, id)).toMatchObject({ source: 'chat', title: 'Secret plan of the merger' });
    expect(await workOf(bob)).toEqual([]);
    expect(await workOf(owner)).toEqual([]);
  });

  it('a group DM run is seen by its members only, also when it belongs to a task', async () => {
    const channelId = await dm(ala, [bob.user.id], [agent.id]);
    const id = await insertRun({ acting: ala.user.id, context: { channelId, taskId: crypto.randomUUID() } });
    expect(await itemOf(bob, id)).toMatchObject({ title: 'Secret plan of the merger' });
    expect(await workOf(owner)).toEqual([]);
  });

  it('a private channel run is hidden from an admin who is not in the channel', async () => {
    const id = await insertRun({ acting: ala.user.id, context: { channelId: await channel(ala, { name: 'secret', kind: 'private' }) } });
    expect(await itemOf(ala, id)).toBeDefined();
    expect(await workOf(owner)).toEqual([]);
  });

  it('a public channel run shows its state without the task', async () => {
    const id = await insertRun({ acting: ala.user.id, context: { channelId: await channel(ala, { name: 'open', kind: 'public' }) } });
    expect(await itemOf(bob, id)).toMatchObject({ state: 'working', source: 'chat', title: null });
  });

  it('work somebody started directly with the agent stays theirs', async () => {
    const id = await insertRun({ acting: ala.user.id, context: { trigger: 'manual' } });
    expect(await itemOf(ala, id)).toMatchObject({ source: 'direct' });
    expect(await workOf(bob)).toEqual([]);
    expect(await workOf(owner)).toEqual([]);
  });
});
