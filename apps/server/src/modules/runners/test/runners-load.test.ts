import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, DeviceLoadResponse, RegisterDeviceResponse } from '@hive/contracts';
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

const SAMPLE = { cpuPercent: 42.5, cpuCount: 8, memoryUsed: 4_000_000_000, memoryTotal: 16_000_000_000 };

const register = async (token: string) => (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', token, { name: `VPS ${Math.random().toString(36).slice(2, 6)}`, os: 'linux' })).body;

async function connect(token: string, features: string[], registered?: RegisterDeviceResponse): Promise<{ id: string; ws: WebSocket }> {
  const reg = registered ?? (await register(token));
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${reg.token}` } });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.3.0', os: 'linux', protocol: 2, features: ['seq', 'resume', ...features] }));
  return { id: reg.device.id, ws };
}

async function close(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return;
  await new Promise<void>((resolve) => {
    ws.once('close', () => resolve());
    ws.close();
  });
}

const load = async (token: string) => (await api<DeviceLoadResponse>('GET', '/api/runners/devices/load', token)).body.machines;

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

describe('device load (PLQ-789, D135)', () => {
  it('keeps the latest sample of an online device and drops it when the device goes offline', async () => {
    const { id, ws } = await connect(member.token, ['host_metrics']);
    await waitFor(async () => (await load(member.token)).some((m) => m.deviceId === id));
    ws.send(JSON.stringify({ t: 'device.metrics', metrics: SAMPLE }));
    const machine = await waitFor(async () => (await load(member.token)).find((m) => m.deviceId === id && m.metrics));
    expect(machine.metrics).toEqual(SAMPLE);
    expect(machine.measuredAt).not.toBeNull();
    expect(machine.reportsMetrics).toBe(true);
    ws.send(JSON.stringify({ t: 'device.metrics', metrics: { ...SAMPLE, cpuPercent: 90 } }));
    await waitFor(async () => (await load(member.token)).find((m) => m.deviceId === id)?.metrics?.cpuPercent === 90);
    await close(ws);
    await waitFor(async () => !(await load(member.token)).some((m) => m.deviceId === id));
  });

  it('shows an older device without the feature as online with an unknown load', async () => {
    const { id, ws } = await connect(member.token, []);
    await waitFor(async () => (await load(member.token)).some((m) => m.deviceId === id));
    ws.send(JSON.stringify({ t: 'device.metrics', metrics: SAMPLE }));
    await new Promise((r) => setTimeout(r, 200));
    expect((await load(member.token)).find((m) => m.deviceId === id)).toMatchObject({ reportsMetrics: false, metrics: null });
    await close(ws);
  });

  it('lists only the devices the caller may see', async () => {
    const mine = await connect(admin.token, ['host_metrics']);
    await waitFor(async () => (await load(admin.token)).some((m) => m.deviceId === mine.id));
    expect((await load(member.token)).some((m) => m.deviceId === mine.id)).toBe(false);
    await close(mine.ws);
  });

  it('handles a report sent while the connection is still being stored after the buffered hello', async () => {
    const reg = await register(member.token);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let locked = () => {};
    const rowLocked = new Promise<void>((r) => (locked = r));
    const tx = t.db.begin(async (sql) => {
      await sql`SELECT id FROM runner_devices WHERE id = ${reg.device.id} FOR UPDATE`;
      locked();
      await held;
    });
    await rowLocked;
    const { id, ws } = await connect(member.token, ['host_metrics'], reg);
    await waitFor(async () => (await load(member.token)).some((m) => m.deviceId === id));
    ws.send(JSON.stringify({ t: 'device.metrics', metrics: SAMPLE }));
    await new Promise((r) => setTimeout(r, 200));
    release();
    await tx;
    const machine = await waitFor(async () => (await load(member.token)).find((m) => m.deviceId === id && m.metrics));
    expect(machine.metrics).toEqual(SAMPLE);
    await close(ws);
  });

  it('refuses a caller without a session', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/runners/devices/load' });
    expect(res.statusCode).toBe(401);
  });
});
