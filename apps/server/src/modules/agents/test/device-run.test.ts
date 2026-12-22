import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, Id, RunnerJob } from '@hive/contracts';
import { installFakeDevices, type FakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';

let t: TestApp;
let devices: FakeDevices;
let pluginsDir: string;
let user: AuthTokenResponse;

type RunView = { run: AgentRunDetails; events: PersistedRunEvent[]; approvals: AgentApproval[] };

async function api<T = unknown>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(user.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const runOf = async (runId: Id) => (await api<RunView>('GET', `/api/agents/runs/${runId}`)).body;

async function createAgent(): Promise<AgentDetails> {
  return (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: `Worker ${crypto.randomUUID().slice(0, 6)}`, permissions: 'full' })).body.agent;
}

async function startWaitingRun(): Promise<{ runId: Id; job: RunnerJob }> {
  const agent = await createAgent();
  const { run } = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'wait' })).body;
  await waitUntil(async () => (await runOf(run.id)).run.status === 'running' && fakeState().sessions.length > 0);
  return { runId: run.id, job: devices.jobOf(run.id)! };
}

function callRunMcp(token: string, method: string, params: object = {}) {
  return t.app.inject({
    method: 'POST',
    url: '/mcp/run',
    headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    payload: { jsonrpc: '2.0', id: 1, method, params },
  });
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  devices = installFakeDevices(t);
  user = await t.login('ola@device-run.test', 'Ola');
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  fakeState().connected = true;
  fakeState().sessions.length = 0;
});

describe('a run on a device of the payer', () => {
  it('the same idempotency key returns the same run, also after it finished', async () => {
    const agent = await createAgent();
    const start = (idempotencyKey: string) => t.services.agents.runAgent(agent.id, { prompt: 'Step 1', actingUserId: user.user.id, idempotencyKey });
    const [a, b] = await Promise.all([start('wf:1:step:1'), start('wf:1:step:1')]);
    expect(a.runId).toBe(b.runId);
    expect(await a.done).toMatchObject({ status: 'succeeded' });
    const again = await start('wf:1:step:1');
    expect(again.runId).toBe(a.runId);
    expect(await again.done).toMatchObject({ status: 'succeeded' });
    const other = await start('wf:1:step:2');
    expect(other.runId).not.toBe(a.runId);
    await other.done;
    expect(devices.jobs.filter((job) => job.agentId === agent.id)).toHaveLength(2);
  });

  it('/mcp/run serves the run tools only to the token of an active run', async () => {
    const { runId, job } = await startWaitingRun();
    const token = job.mcp!.token;
    expect((await callRunMcp('hive_run_nope', 'tools/list')).statusCode).toBe(401);
    const names = (await callRunMcp(token, 'tools/list')).json<{ result: { tools: { name: string }[] } }>().result.tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['search_knowledge', 'create_task', 'request_approval']));
    const unavailable = await callRunMcp(token, 'tools/call', { name: 'recall', arguments: { query: 'x' } });
    expect(unavailable.statusCode).toBe(200);
    expect(unavailable.body).toContain('is not available');

    const waiting = callRunMcp(token, 'tools/call', { name: 'request_approval', arguments: { title: 'Deploy?', detail: 'prod' } }).then((res) => res);
    await waitUntil(async () => (await runOf(runId)).approvals.some((x) => x.title === 'Deploy?'));
    const asked = (await runOf(runId)).approvals.find((x) => x.title === 'Deploy?')!;
    expect((await api('POST', `/api/agents/approvals/${asked.id}`, { decision: 'approve' })).status).toBe(200);
    const streamed = await waiting;
    expect(streamed.headers['content-type']).toContain('text/event-stream');
    expect(streamed.body).toMatch(/^event: message\ndata: .*approved/m);

    expect((await api('POST', `/api/agents/runs/${runId}/cancel`, {})).status).toBe(200);
    await waitUntil(async () => (await runOf(runId)).run.status === 'cancelled');
    expect((await callRunMcp(token, 'tools/list')).statusCode).toBe(410);
  });

  it('is steered and cancelled by the person who started it', async () => {
    const { runId } = await startWaitingRun();
    expect((await api('POST', `/api/agents/runs/${runId}/steer`, { text: 'use TypeScript' })).status).toBe(200);
    expect(devices.steered).toContainEqual({ runId, text: 'use TypeScript' });
    await waitUntil(async () => (await runOf(runId)).events.some((e) => e.type === 'user_message'));
    const steered = (await runOf(runId)).events.find((e) => e.type === 'user_message');
    expect(steered?.data).toMatchObject({ type: 'user_message', text: 'use TypeScript', mode: 'steer', authorId: user.user.id });
    const [audit] = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE target = ${runId} AND action = 'agent.run.steered'`;
    expect(audit?.n).toBe(1);

    expect((await api('POST', `/api/agents/runs/${runId}/cancel`, {})).status).toBe(200);
    await waitUntil(async () => (await runOf(runId)).run.status === 'cancelled');
    expect((await runOf(runId)).run.error).toMatch(/Cancelled by/);
  });
});
