import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, FeaturesResponse, LocalSession, LocalSessionsResponse, OrgWithRole, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

let t: TestApp;
let base: string;
let owner: AuthTokenResponse;
let orgId: string;

type DeviceSettings = Extract<RunnerServerMessage, { t: 'device.settings' }>;

async function api<T = unknown>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(owner.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false | 0> | T | null | undefined | false | 0, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const pane: LocalSession = {
  id: 'herdr:default:w1:p1',
  source: 'herdr',
  workspace: 'default',
  herdrSession: 'default',
  paneId: 'w1:p1',
  workspaceId: 'w1',
  tabId: 'w1:t1',
  agent: 'claude',
  title: 'login refactor',
  status: 'blocked',
  cwd: '/Users/ewa/repo',
  focused: true,
};

class Device {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.ws.send(
      JSON.stringify({ t: 'hello', runnerVersion: '0.2.0', os: 'macOS', protocol: 2, features: ['seq', 'resume', 'approvals', 'steer', 'local_sessions', 'local_sessions_live'], activeRuns: [] }),
    );
  }
  settings(): DeviceSettings[] {
    return this.messages.filter((m): m is DeviceSettings => m.t === 'device.settings');
  }
  nthSettings(index: number): Promise<DeviceSettings> {
    return waitFor(() => this.settings()[index]);
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

const setFeature = (enabled: boolean | null) => api<FeaturesResponse>('PUT', '/api/me/features/herdr', { enabled });
const OFF = { export: false, import: false };
const ON = { export: true, import: true };

beforeAll(async () => {
  t = await createTestApp({ modules: ['runners', 'workspace-tools'] });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ewa-exp@example.com', 'Ewa');
  orgId = (await api<{ orgs: OrgWithRole[] }>('GET', '/api/orgs')).body.orgs[0]!.id;
});

afterAll(async () => {
  await t?.close();
});

describe('herdr as an experimental feature (D46)', () => {
  it('is off by default: the device leaves herdr alone and no herdr route answers', async () => {
    const features = (await api<FeaturesResponse>('GET', '/api/features')).body.features;
    expect(features.find((f) => f.id === 'herdr')).toMatchObject({ default: false, enabled: false });

    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', { name: 'MacBook', os: 'macOS' })).body;
    const dev = new Device();
    await dev.connect(reg.token);
    expect((await dev.nthSettings(0)).herdr).toEqual(OFF);

    const patch = await api<{ error: { key?: string } }>('PATCH', `/api/runners/devices/${reg.device.id}`, { herdr: ON });
    expect(patch.status).toBe(400);
    expect(patch.body.error.key).toBe('herdrIntegrationOff');
    expect((await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions')).body.devices).toEqual([]);
    expect((await api('GET', `/api/runners/local-sessions/${reg.device.id}/screen?sessionId=${encodeURIComponent(pane.id)}`)).status).toBe(400);
    expect((await api('POST', `/api/runners/local-sessions/${reg.device.id}/live`, { sessionId: pane.id, mode: 'watch', cols: 80, rows: 24 })).status).toBe(400);
    await dev.close();
  });

  it('follows the switch: off sends herdr off to the device, on brings back the stored switches', async () => {
    await setFeature(true);
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', { name: 'Mac mini', os: 'macOS' })).body;
    const dev = new Device();
    await dev.connect(reg.token);
    await dev.nthSettings(0);
    expect((await api('PATCH', `/api/runners/devices/${reg.device.id}`, { herdr: ON })).status).toBe(200);
    expect((await dev.nthSettings(1)).herdr).toEqual(ON);
    dev.ws.send(JSON.stringify({ t: 'local.sessions', source: 'herdr', available: true, sessions: [pane], error: null }));
    await waitFor(async () => (await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions')).body.devices.find((d) => d.deviceId === reg.device.id)?.sessions.length);

    await setFeature(false);
    expect((await dev.nthSettings(2)).herdr).toEqual(OFF);
    expect((await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions')).body.devices).toEqual([]);
    const listed = (await api<{ devices: { id: string; herdr?: unknown }[] }>('GET', '/api/runners/devices')).body.devices.find((d) => d.id === reg.device.id);
    expect(listed?.herdr).toEqual(ON);

    await setFeature(false);
    await new Promise((r) => setTimeout(r, 150));
    expect(dev.settings()).toHaveLength(3);

    await setFeature(true);
    expect((await dev.nthSettings(3)).herdr).toEqual(ON);

    expect((await api('PUT', `/api/orgs/${orgId}/features/herdr`, { enabled: false })).status).toBe(200);
    expect((await dev.nthSettings(4)).herdr).toEqual(OFF);
    await dev.close();
    const again = new Device();
    await again.connect(reg.token);
    expect((await again.nthSettings(0)).herdr).toEqual(OFF);
    await again.close();
  });
});

describe('the workspace-tools module switch (D86, D98)', () => {
  const toggle = async (enabled: boolean) => expect((await api('PUT', `/api/orgs/${orgId}/modules/workspace-tools`, { enabled })).status).toBe(200);
  const code = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;

  it('off: the device gets every tool off, the routes answer module_off; on: the stored switches come back', async () => {
    expect((await api('PUT', `/api/orgs/${orgId}/features/herdr`, { enabled: true })).status).toBe(200);
    await setFeature(true);
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', { name: 'Studio', os: 'macOS' })).body;
    const dev = new Device();
    await dev.connect(reg.token);
    await dev.nthSettings(0);
    expect((await api('PATCH', `/api/runners/devices/${reg.device.id}`, { herdr: ON })).status).toBe(200);
    expect((await dev.nthSettings(1)).herdr).toEqual(ON);

    await toggle(false);
    try {
      expect((await dev.nthSettings(2)).integrations).toEqual({ herdr: OFF, orca: OFF, rex: OFF });
      for (const [method, url, body] of [
        ['GET', '/api/runners/local-sessions', undefined],
        ['GET', `/api/runners/local-sessions/${reg.device.id}/screen?sessionId=${encodeURIComponent(pane.id)}`, undefined],
        ['POST', `/api/runners/local-sessions/${reg.device.id}/live`, { sessionId: pane.id, mode: 'observe', cols: 80, rows: 24 }],
        ['GET', `/api/runners/orca/handoffs?taskId=${reg.device.id}`, undefined],
        ['PATCH', `/api/runners/devices/${reg.device.id}`, { herdr: OFF }],
      ] as const) {
        const res = await api(method, url, body);
        expect(res.status, `${method} ${url}`).toBe(404);
        expect(code(res), `${method} ${url}`).toBe('module_off');
      }
      expect((await api('PATCH', `/api/runners/devices/${reg.device.id}`, { name: 'Studio 2' })).status).toBe(200);
      const listed = (await api<{ devices: { id: string; herdr?: unknown }[] }>('GET', '/api/runners/devices')).body.devices.find((d) => d.id === reg.device.id);
      expect(listed?.herdr).toEqual(ON);
    } finally {
      await toggle(true);
    }
    expect((await dev.nthSettings(3)).herdr).toEqual(ON);
    expect((await api('GET', '/api/runners/local-sessions')).status).toBe(200);
    await dev.close();
  });
});
