import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, Device, LocalSession, LocalSessionsResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

/** docs/HIVE5-CORE.md §17: herdr opt-in per device, local sessions over /ws/runner, owner-only reads. */

let t: TestApp;
let base: string;
let owner: AuthTokenResponse;
let other: AuthTokenResponse;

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

/** a hive5-core runner that knows `local_sessions` (or not) */
class Device2 {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string, features: string[] = ['seq', 'resume', 'approvals', 'steer', 'local_sessions']): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.2.0', os: 'macOS', protocol: 2, features, activeRuns: [] });
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  next<T extends RunnerServerMessage['t']>(type: T, pred: (m: Extract<RunnerServerMessage, { t: T }>) => boolean = () => true): Promise<Extract<RunnerServerMessage, { t: T }>> {
    return waitFor(() => this.messages.find((m) => m.t === type && pred(m as Extract<RunnerServerMessage, { t: T }>)) as Extract<RunnerServerMessage, { t: T }> | undefined);
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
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
  status: 'working',
  cwd: '/Users/ewa/repo',
  focused: true,
};

beforeAll(async () => {
  t = await createTestApp({ modules: ['runners'] });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ewa-herdr@example.com', 'Ewa');
  // herdr is an experimental feature, off by default (D46)
  await t.app.inject({ method: 'PUT', url: '/api/me/features/herdr', headers: t.bearer(owner.token), payload: { enabled: true } });
  other = await t.login('adam-herdr@example.com', 'Adam');
});

afterAll(async () => {
  await t?.close();
});

async function register(): Promise<RegisterDeviceResponse> {
  return (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'MacBook Ewy', os: 'macOS' })).body;
}

describe('herdr integration (local sessions)', () => {
  it('is off by default; the owner turns it on and the device gets the settings', async () => {
    const reg = await register();
    expect(reg.device.herdr).toEqual({ export: false, import: false });
    const dev = new Device2();
    await dev.connect(reg.token);
    // settings follow every hello
    expect((await dev.next('device.settings')).herdr).toEqual({ export: false, import: false });

    const patched = await api<{ device: Device }>('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { herdr: { export: true, import: true } });
    expect(patched.status).toBe(200);
    expect(patched.body.device.herdr).toEqual({ export: true, import: true });
    await dev.next('device.settings', (m) => m.herdr.import);
    // others may not change it (and a shared device does not show its owner's terminal)
    await api('POST', `/api/runners/devices/${reg.device.id}/shares`, owner.token, { userId: other.user.id });
    expect((await api('PATCH', `/api/runners/devices/${reg.device.id}`, other.token, { herdr: { export: false, import: false } })).status).toBe(403);
    await dev.close();
  });

  it('lists what the device reports, live, only to the owner, and reads a pane through the device', async () => {
    const reg = await register();
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { herdr: { export: false, import: true } });
    await api('POST', `/api/runners/devices/${reg.device.id}/shares`, owner.token, { userId: other.user.id });
    const dev = new Device2();
    await dev.connect(reg.token);
    await dev.next('device.settings');
    dev.send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [pane, { ...pane, id: 'herdr:default:w1:p2', paneId: 'w1:p2', status: 'nonsense' }], error: null });
    const list = await waitFor(async () => {
      const r = (await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions', owner.token)).body;
      const mine = r.devices.find((d) => d.deviceId === reg.device.id);
      return mine && mine.sessions.length > 0 ? mine : null;
    });
    expect(list.online).toBe(true);
    expect(list.available).toBe(true);
    expect(list.sessions[0]).toEqual(pane);
    expect(list.sessions[1]!.status).toBe('unknown');
    // the person the device is shared with does not see the owner's herdr sessions
    const theirs = (await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions', other.token)).body;
    expect(theirs.devices.find((d) => d.deviceId === reg.device.id)).toBeUndefined();
    expect((await api('GET', `/api/runners/local-sessions/${reg.device.id}/screen?sessionId=${encodeURIComponent(pane.id)}`, other.token)).status).toBe(403);

    // screen: the server asks the device, the device answers
    const screen = api<{ text: string }>('GET', `/api/runners/local-sessions/${reg.device.id}/screen?sessionId=${encodeURIComponent(pane.id)}&lines=50`, owner.token);
    const ask = await dev.next('local.read');
    expect(ask).toMatchObject({ sessionId: pane.id, lines: 50 });
    dev.send({ t: 'local.read.result', requestId: ask.requestId, text: '> claude\nGotowe.' });
    expect((await screen).body).toEqual({ text: '> claude\nGotowe.' });
    // an error from the device is shown as such
    const failing = api<{ error: { message: string } }>('GET', `/api/runners/local-sessions/${reg.device.id}/screen?sessionId=${encodeURIComponent(pane.id)}`, owner.token);
    const ask2 = await dev.next('local.read', (m) => m.requestId !== ask.requestId);
    dev.send({ t: 'local.read.result', requestId: ask2.requestId, error: 'The herdr session does not work' });
    const res = await failing;
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('The herdr session does not work');
    // unknown session ids never reach the device
    expect((await api('GET', `/api/runners/local-sessions/${reg.device.id}/screen?sessionId=herdr:default:w9:p9`, owner.token)).status).toBe(404);

    // going offline clears the list
    await dev.close();
    const after = await waitFor(async () => {
      const r = (await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions', owner.token)).body.devices.find((d) => d.deviceId === reg.device.id);
      return r && !r.online ? r : null;
    });
    expect(after.sessions).toEqual([]);
  });

  it('PLQ-543: keeps the switches per tool in `integrations`, and the older `herdr` field still works', async () => {
    const reg = await register();
    // every known tool is present, a tool not switched on is off (PLQ-544 added Orca)
    expect(reg.device.integrations).toEqual({ herdr: { export: false, import: false }, orca: { export: false, import: false }, rex: { export: false, import: false } });
    const dev = new Device2();
    await dev.connect(reg.token);
    const first = await dev.next('device.settings');
    expect(first.integrations).toEqual({ herdr: { export: false, import: false }, orca: { export: false, import: false }, rex: { export: false, import: false } });

    const patched = await api<{ device: Device }>('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { herdr: { export: true, import: false } } });
    expect(patched.status).toBe(200);
    expect(patched.body.device.integrations).toEqual({ herdr: { export: true, import: false }, orca: { export: false, import: false }, rex: { export: false, import: false } });
    expect(patched.body.device.herdr).toEqual({ export: true, import: false });
    // devices older than PLQ-543 read `herdr`, newer ones `integrations`: both say the same
    const pushed = await dev.next('device.settings', (m) => m.herdr.export);
    expect(pushed.integrations.herdr).toEqual(pushed.herdr);

    // `integrations` wins over `herdr` for the same tool
    const both = await api<{ device: Device }>('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, {
      herdr: { export: false, import: false },
      integrations: { herdr: { export: false, import: true } },
    });
    expect(both.body.device.integrations?.herdr).toEqual({ export: false, import: true });
    const rows = await t.db<{ integrations: unknown }[]>`SELECT integrations FROM runner_devices WHERE id = ${reg.device.id}`;
    expect(rows[0]?.integrations).toEqual({ herdr: { export: false, import: true } });
    const audit = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE target = ${reg.device.id} AND action = 'runner.device.herdr'`;
    expect(audit).toHaveLength(2);
    await dev.close();
  });

  it('PLQ-543: takes sessions from a device older than PLQ-543 (only `herdrSession`) and lists them with `workspace`', async () => {
    const reg = await register();
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { herdr: { export: false, import: true } });
    const dev = new Device2();
    await dev.connect(reg.token);
    await dev.next('device.settings');
    const { workspace: _workspace, ...old } = pane;
    dev.send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [old, { ...pane, id: 'herdr:default:w1:p3', paneId: 'w1:p3', herdrSession: undefined }], error: null });
    const list = await waitFor(async () => {
      const r = (await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions', owner.token)).body;
      const mine = r.devices.find((d) => d.deviceId === reg.device.id);
      return mine && mine.sessions.length > 0 ? mine : null;
    });
    expect(list.sessions[0]).toEqual(pane);
    expect(list.sessions[1]).toMatchObject({ workspace: 'default', herdrSession: 'default' });
    // a session with neither is dropped with the whole message (an invalid message)
    dev.send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [{ ...old, herdrSession: undefined }], error: null });
    dev.send({ t: 'local.sessions', source: 'orca', available: true, sessions: [], error: null });
    await new Promise((r) => setTimeout(r, 200));
    const still = (await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions', owner.token)).body.devices.find((d) => d.deviceId === reg.device.id);
    expect(still?.sessions).toHaveLength(2);
    await dev.close();
  });

  it('ignores local messages from runners that did not announce the feature', async () => {
    const reg = await register();
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { herdr: { export: false, import: true } });
    const dev = new Device2();
    await dev.connect(reg.token, ['seq', 'resume', 'approvals', 'steer']);
    await new Promise((r) => setTimeout(r, 200));
    expect(dev.messages.some((m) => m.t === 'device.settings')).toBe(false);
    dev.send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [pane], error: null });
    await new Promise((r) => setTimeout(r, 200));
    const mine = (await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions', owner.token)).body.devices.find((d) => d.deviceId === reg.device.id);
    expect(mine?.sessions).toEqual([]);
    const screen = await api('GET', `/api/runners/local-sessions/${reg.device.id}/screen?sessionId=${encodeURIComponent(pane.id)}`, owner.token);
    expect(screen.status).toBe(404);
    await dev.close();
  });
});
