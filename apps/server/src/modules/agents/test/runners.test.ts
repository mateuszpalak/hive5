import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, Device, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/** PLAN §4a: device registry, /ws/runner protocol, waiting_for_runner, resume / move to server. */

let t: TestApp;
let base: string;
let owner: AuthTokenResponse;
let other: AuthTokenResponse;
let pluginsDir: string;
let catalogDir: string;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const runOf = async (runId: string, token = owner.token) => (await api<{ run: AgentRunDetails; events: PersistedRunEvent[] }>('GET', `/api/agents/runs/${runId}`, token)).body;

/** A minimal device runner speaking the /ws/runner protocol. */
class FakeDevice {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.1.0-test', os: 'linux' });
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  async next<T extends RunnerServerMessage['t']>(t: T): Promise<Extract<RunnerServerMessage, { t: T }>> {
    return waitFor(async () => this.messages.find((m) => m.t === t) as Extract<RunnerServerMessage, { t: T }> | undefined);
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-runners-catalog-'));
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ola@example.com', 'Ola');
  other = await t.login('jan@example.com', 'Jan');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('device registry', () => {
  it('registers, lists and revokes devices; sharing is refused (D60, c1)', async () => {
    const reg = await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'MacBook', os: 'macos' });
    expect(reg.status).toBe(201);
    expect(reg.body.token).toMatch(/^hive_dev_/);
    expect(reg.body.device).toMatchObject({ name: 'MacBook', online: false, ownerId: owner.user.id });
    const id = reg.body.device.id;

    expect((await api<{ devices: Device[] }>('GET', '/api/runners/devices', other.token)).body.devices).toHaveLength(0);
    expect((await api('POST', `/api/runners/devices/${id}/shares`, other.token, { userId: other.user.id })).status).toBe(403);
    // D60 (c1): a device runs only its owner's runs, so it can no longer be shared
    const shared = await api<{ error: { message: string } }>('POST', `/api/runners/devices/${id}/shares`, owner.token, { userId: other.user.id });
    expect(shared.status).toBe(400);
    expect(shared.body.error.message).toMatch(/only its owner's agent runs/);
    expect((await api<{ devices: Device[] }>('GET', '/api/runners/devices', other.token)).body.devices).toHaveLength(0);
    expect((await api('DELETE', `/api/runners/devices/${id}/shares/${other.user.id}`, owner.token)).status).toBe(200);

    // a revoked token cannot connect
    expect((await api('DELETE', `/api/runners/devices/${id}`, owner.token)).status).toBe(204);
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${reg.body.token}` } });
    const code = await new Promise<number>((resolve) => ws.once('close', (c) => resolve(c)));
    expect(code).toBe(4401);
  });
});

describe('runs on devices', () => {
  it('waits for an offline device, runs on it when it connects, and can move to the server', async () => {
    const reg = await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'Laptop', os: 'linux' });
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Local', runnerTarget: 'my-device', permissions: 'full' })).body.agent;

    // D60 (h2): while the transitional server mode is on, someone without a device runs on the server
    const onServer = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, other.token, { prompt: 'hi' });
    expect(onServer.status).toBe(201);
    expect((await waitFor(async () => ((await runOf(onServer.body.run.id, other.token)).run.finishedAt ? runOf(onServer.body.run.id, other.token) : null))).run.runner).toBe('server');
    // ... and never on another person's device (c1)
    const foreign = await api<{ error: { message: string } }>('POST', `/api/agents/${agent.id}/runs`, other.token, { prompt: 'hi', runnerTarget: `device:${reg.body.device.id}` });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error.message).toMatch(/device/);

    // the chosen device is offline → waiting_for_runner with a deadline (a1: chat 30 min)
    const before = Date.now();
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Fix the test', runnerTarget: `device:${reg.body.device.id}` });
    expect(started.status).toBe(201);
    const runId = started.body.run.id;
    await waitFor(async () => (await runOf(runId)).run.status === 'waiting_for_runner');
    expect((await runOf(runId)).run.runner).toBe(`device:${reg.body.device.id}`);
    const until = new Date((await runOf(runId)).run.runnerWaitUntil!).getTime();
    expect(until - before).toBeGreaterThanOrEqual(30 * 60_000 - 5_000);
    expect(until - before).toBeLessThanOrEqual(30 * 60_000 + 60_000);
    expect((await api('POST', `/api/agents/runs/${runId}/resume`, owner.token)).status).toBe(400);
    // other users cannot see / control the run
    expect((await api('POST', `/api/agents/runs/${runId}/resume`, other.token)).status).toBe(404);

    // the device connects → the run is dispatched with the server-built instructions
    const device = new FakeDevice();
    await device.connect(reg.body.token);
    const start = await device.next('run.start');
    expect(start.job).toMatchObject({ runId, prompt: 'Fix the test', permissionMode: 'full' });
    expect(start.job.systemPrompt).toContain('Local');
    await waitFor(async () => (await runOf(runId)).run.status === 'running');
    const devices = await api<{ devices: Device[] }>('GET', '/api/runners/devices', owner.token);
    expect(devices.body.devices.find((d) => d.id === reg.body.device.id)?.online).toBe(true);

    // same event format as the server runner
    device.send({ t: 'run.event', runId, event: { type: 'message', text: 'Fixed locally' } });
    device.send({ t: 'run.event', runId: crypto.randomUUID(), event: { type: 'message', text: 'a foreign run' } });
    device.send({ t: 'run.done', runId, status: 'succeeded', result: 'Done', error: null, providerSessionId: 'local-1' });
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'succeeded' ? r : null;
    });
    expect(done.run.result).toBe('Done');
    expect(done.events.map((e) => e.type)).toEqual(expect.arrayContaining(['status', 'message', 'done']));
    expect(JSON.stringify(done.events)).not.toContain('a foreign run');

    // offline again → a new run waits; "move to server" runs it with the server runner
    await device.close();
    await waitFor(async () => (await api<{ devices: Device[] }>('GET', '/api/runners/devices', owner.token)).body.devices.every((d) => !d.online));
    const second = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Second', runnerTarget: `device:${reg.body.device.id}` })).body.run.id;
    await waitFor(async () => (await runOf(second)).run.status === 'waiting_for_runner');
    expect((await api('POST', `/api/agents/runs/${second}/move-to-server`, owner.token)).status).toBe(200);
    const moved = await waitFor(async () => {
      const r = await runOf(second);
      return r.run.status !== 'waiting_for_runner' && r.run.finishedAt ? r : null;
    });
    expect(moved.run.runner).toBe('server');
    expect(moved.run.status).toBe('succeeded');

    // a waiting run can be cancelled
    const third = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Third', runnerTarget: `device:${reg.body.device.id}` })).body.run.id;
    await waitFor(async () => (await runOf(third)).run.status === 'waiting_for_runner');
    expect((await api('POST', `/api/agents/runs/${third}/cancel`, owner.token)).status).toBe(200);
    await waitFor(async () => (await runOf(third)).run.status === 'cancelled');
  });
});
