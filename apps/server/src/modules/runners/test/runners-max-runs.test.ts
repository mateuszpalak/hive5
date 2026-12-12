import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, Device, DevicesResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

let t: TestApp;
let base: string;
let admin: AuthTokenResponse;
let member: AuthTokenResponse;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

type MaxRunsAsk = Extract<RunnerServerMessage, { t: 'config.max_runs' }>;

class Runner {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  answer: ((ask: MaxRunsAsk) => Record<string, unknown> | null) | null = (ask) => ({ maxConcurrentRuns: Math.min(ask.maxConcurrentRuns, 64) });
  async connect(token: string, features: string[], maxConcurrentRuns: number): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as RunnerServerMessage;
      this.messages.push(msg);
      if (msg.t !== 'config.max_runs' || !this.answer) return;
      const reply = this.answer(msg);
      if (reply) this.ws.send(JSON.stringify({ t: 'config.max_runs.result', requestId: msg.requestId, ...reply }));
    });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.3.0', os: 'linux', protocol: 2, features: ['seq', 'resume', ...features], maxConcurrentRuns }));
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

const deviceOf = async (token: string, id: string) => (await api<DevicesResponse>('GET', '/api/runners/devices', token)).body.devices.find((d) => d.id === id);

async function onlineDevice(token: string, features: string[], maxRuns = 2): Promise<{ device: Device; runner: Runner }> {
  const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', token, { name: `Mini PC ${Math.random().toString(36).slice(2, 6)}`, os: 'linux' })).body;
  const runner = new Runner();
  await runner.connect(reg.token, features, maxRuns);
  const device = await waitFor(async () => {
    const d = await deviceOf(token, reg.device.id);
    return d?.online && d.maxConcurrentRuns === maxRuns ? d : null;
  });
  return { device, runner };
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['runners'] });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  admin = await t.login('nina@example.com', 'Nina');
  member = await t.login('piotr@example.com', 'Piotr');
});

afterAll(async () => {
  await t?.close();
});

describe('agents at once on a remote device (PLQ-679, D103)', () => {
  it('lets the owner change the limit; the runner applies it and the device reports the new value', async () => {
    const { device, runner } = await onlineDevice(member.token, ['max_runs_config']);
    expect(device.maxRunsSettable).toBe(true);
    const res = await api<{ device: Device }>('PUT', `/api/runners/devices/${device.id}/max-runs`, member.token, { maxConcurrentRuns: 5 });
    expect(res.status).toBe(200);
    expect(res.body.device.maxConcurrentRuns).toBe(5);
    expect(runner.messages.filter((m) => m.t === 'config.max_runs').map((m) => (m as MaxRunsAsk).maxConcurrentRuns)).toEqual([5]);
    expect((await deviceOf(member.token, device.id))?.maxConcurrentRuns).toBe(5);
    await runner.close();
    const offline = await waitFor(async () => {
      const d = await deviceOf(member.token, device.id);
      return d && !d.online ? d : null;
    });
    expect(offline.maxConcurrentRuns).toBe(5);
    expect(offline.maxRunsSettable).toBeNull();
    const refused = await api<{ error: { message: string } }>('PUT', `/api/runners/devices/${device.id}/max-runs`, member.token, { maxConcurrentRuns: 3 });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/offline/);
  });

  it('refuses everyone but the owner, admins included, and shows them the value read-only', async () => {
    const { device, runner } = await onlineDevice(member.token, ['max_runs_config'], 3);
    const seen = await deviceOf(admin.token, device.id);
    expect(seen?.maxConcurrentRuns).toBe(3);
    const res = await api('PUT', `/api/runners/devices/${device.id}/max-runs`, admin.token, { maxConcurrentRuns: 8 });
    expect(res.status).toBe(403);
    expect(runner.messages.some((m) => m.t === 'config.max_runs')).toBe(false);
    await runner.close();
  });

  it('validates the value range', async () => {
    const { device, runner } = await onlineDevice(member.token, ['max_runs_config']);
    for (const bad of [0, 65, 2.5, '4', null]) {
      const res = await api('PUT', `/api/runners/devices/${device.id}/max-runs`, member.token, { maxConcurrentRuns: bad });
      expect(res.status, String(bad)).toBe(400);
    }
    expect(runner.messages.some((m) => m.t === 'config.max_runs')).toBe(false);
    await runner.close();
  });

  it('says to update an older runner and keeps its reported value read-only', async () => {
    const { device, runner } = await onlineDevice(member.token, [], 4);
    expect(device.maxRunsSettable).toBe(false);
    const res = await api<{ error: { message: string } }>('PUT', `/api/runners/devices/${device.id}/max-runs`, member.token, { maxConcurrentRuns: 6 });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/update the runner/);
    expect(runner.messages.some((m) => m.t === 'config.max_runs')).toBe(false);
    await runner.close();
  });

  it('reports a runner that could not save the limit and keeps the old value', async () => {
    const { device, runner } = await onlineDevice(member.token, ['max_runs_config']);
    runner.answer = () => ({ error: 'Permission denied' });
    const res = await api<{ error: { message: string } }>('PUT', `/api/runners/devices/${device.id}/max-runs`, member.token, { maxConcurrentRuns: 7 });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/did not confirm/);
    expect((await deviceOf(member.token, device.id))?.maxConcurrentRuns).toBe(2);
    await runner.close();
  });
});
