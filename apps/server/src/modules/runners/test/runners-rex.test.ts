import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, Device, DeviceLocalSessions, LocalLiveAttachResponse, LocalSession, LocalSessionsResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

/**
 * PLQ-547 (D54, docs/HIVE5-CORE.md §17.10): Rex, an experiment, next to herdr and Orca. Behind its
 * own experimental feature, both directions stored, owner only; its sessions have the preview and
 * a live view relayed through the device (typing only from the owner, audited as `runner.rex.*`,
 * D38); switching its import off ends its views only.
 */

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

const REX_DEVICE = ['seq', 'resume', 'approvals', 'steer', 'local_sessions', 'local_sessions_live', 'local_sessions_rex'];

class FakeDevice {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string, features: string[] = REX_DEVICE): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString()) as RunnerServerMessage;
      this.messages.push(m);
      // answer reads like hive5-core: the text of the session asked for
      if (m.t === 'local.read') this.send({ t: 'local.read.result', requestId: m.requestId, text: `screen of ${m.sessionId}` });
    });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.2.0', os: 'Linux', protocol: 2, features, activeRuns: [] });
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

const herdrPane: LocalSession = {
  id: 'herdr:default:w1:p1',
  source: 'herdr',
  workspace: 'default',
  herdrSession: 'default',
  paneId: 'w1:p1',
  workspaceId: 'w1',
  tabId: 'w1:t1',
  agent: 'claude',
  title: 'herdr agent',
  status: 'working',
  cwd: '/home/ewa/repo',
  focused: false,
};

const rexBlock: LocalSession = {
  id: 'rex:local:01a10d99-0c06-7795-bf67-798ce4c36a33',
  source: 'rex',
  workspace: 'local',
  paneId: '01a10d99-0c06-7795-bf67-798ce4c36a33',
  workspaceId: 'Research',
  tabId: '01a10d98-1111-7000-8000-000000000001',
  agent: 'claude',
  title: 'Fix the login redirect',
  status: 'blocked',
  cwd: '/home/ewa/src/shop',
  focused: false,
};

beforeAll(async () => {
  t = await createTestApp({ modules: ['runners'] });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ewa-rex@example.com', 'Ewa');
  other = await t.login('adam-rex@example.com', 'Adam');
});

afterAll(async () => {
  await t?.close();
});

async function feature(id: 'herdr' | 'rex', enabled: boolean | null, token = owner.token): Promise<void> {
  await t.app.inject({ method: 'PUT', url: `/api/me/features/${id}`, headers: t.bearer(token), payload: { enabled } });
}

async function register(): Promise<RegisterDeviceResponse> {
  return (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'Laptop Ewy', os: 'Linux' })).body;
}

async function listed(deviceId: string, source: 'herdr' | 'rex', token = owner.token): Promise<DeviceLocalSessions | undefined> {
  const r = await api<LocalSessionsResponse>('GET', `/api/runners/local-sessions?source=${source}`, token);
  return r.body.devices.find((d) => d.deviceId === deviceId);
}

describe('Rex integration (PLQ-547)', () => {
  it('is off by default and refused while its experimental feature is off (D54)', async () => {
    const reg = await register();
    expect(reg.device.integrations?.rex).toEqual({ export: false, import: false });
    const patched = await api<{ error: { key: string } }>('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { rex: { export: true, import: true } } });
    expect(patched.status).toBe(400);
    expect(patched.body.error.key).toBe('rexIntegrationOff');
    expect((await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions?source=rex', owner.token)).body.devices).toEqual([]);
  });

  it('stores both directions, lists and previews Rex sessions for the owner only, and relays a live view', async () => {
    await feature('herdr', true);
    await feature('rex', true);
    const reg = await register();
    const patched = await api<{ device: Device }>('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, {
      integrations: { herdr: { export: false, import: true }, rex: { export: true, import: true } },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.device.integrations?.rex).toEqual({ export: true, import: true });
    const audited = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE target = ${reg.device.id} AND action = 'runner.device.rex'`;
    expect(audited).toHaveLength(1);
    await api('POST', `/api/runners/devices/${reg.device.id}/shares`, owner.token, { userId: other.user.id });

    const dev = new FakeDevice();
    await dev.connect(reg.token);
    const settings = await dev.next('device.settings');
    expect(settings.integrations.rex).toEqual({ export: true, import: true });

    dev.send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [herdrPane], error: null });
    // a session of another tool inside Rex's snapshot is dropped
    dev.send({ t: 'local.sessions', source: 'rex', available: true, sessions: [rexBlock, herdrPane], error: null, version: '0.1.0' });
    const rex = await waitFor(async () => {
      const d = await listed(reg.device.id, 'rex');
      return d && d.sessions.length > 0 ? d : null;
    });
    expect(rex).toMatchObject({ source: 'rex', available: true, version: '0.1.0', live: true, outdated: false });
    expect(rex.sessions.map((s) => s.id)).toEqual([rexBlock.id]);
    expect((await listed(reg.device.id, 'herdr'))?.sessions.map((s) => s.id)).toEqual([herdrPane.id]);

    const screen = await api<{ text: string }>('GET', `/api/runners/local-sessions/${reg.device.id}/screen?source=rex&sessionId=${encodeURIComponent(rexBlock.id)}`, owner.token);
    expect(screen.body.text).toBe(`screen of ${rexBlock.id}`);
    // the device is shared, its owner's Rex is not
    expect(await listed(reg.device.id, 'rex', other.token)).toBeUndefined();
    const url = `/api/runners/local-sessions/${reg.device.id}/live`;
    expect((await api('POST', url, other.token, { sessionId: rexBlock.id, mode: 'control' })).status).toBe(403);
    expect((await api('POST', url, owner.token, { sessionId: 'rex:local:0000', mode: 'control' })).status).toBe(404);

    // a live view: opened through the device, typing relayed, audited as runner.rex.*, never the text
    const opening = api<LocalLiveAttachResponse>('POST', url, owner.token, { sessionId: rexBlock.id, mode: 'control', cols: 100, rows: 30 });
    const ask = await dev.next('local.attach');
    expect(ask).toMatchObject({ sessionId: rexBlock.id, mode: 'control' });
    dev.send({ t: 'local.attach.result', attachId: ask.attachId, flavor: 'legacy', cols: null, rows: null, resizable: false });
    const opened = await opening;
    expect(opened.status).toBe(200);
    const attachId = opened.body.attachId;
    expect((await api('POST', `${url}/${attachId}/input`, owner.token, { data: '1\r' })).status).toBe(200);
    expect((await dev.next('local.input')).data).toBe('1\r');
    expect((await api('POST', `${url}/${attachId}/keepalive`, owner.token)).status).toBe(200);

    // switching only herdr's import off leaves the Rex view open
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { herdr: { export: false, import: false } } });
    await dev.next('device.settings', (m) => !m.integrations.herdr.import);
    expect(dev.messages.some((m) => m.t === 'local.detach' && m.attachId === attachId)).toBe(false);
    expect((await api('POST', `${url}/${attachId}/keepalive`, owner.token)).status).toBe(200);

    // switching Rex's import off ends it
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { rex: { export: true, import: false } } });
    expect((await dev.next('local.detach', (m) => m.attachId === attachId)).attachId).toBe(attachId);
    const audit = await waitFor(async () => {
      const rows = await t.db<
        { action: string; data: Record<string, unknown> }[]
      >`SELECT action, data FROM audit_log WHERE target = ${reg.device.id} AND action LIKE 'runner.rex.%' ORDER BY created_at`;
      return rows.length === 2 ? rows : null;
    });
    expect(audit.map((a) => a.action)).toEqual(['runner.rex.control_started', 'runner.rex.control_ended']);
    expect(audit[1]!.data).toMatchObject({ sessionId: rexBlock.id, inputs: 1, bytes: 2, reason: 'removed' });
    expect(JSON.stringify(audit)).not.toContain('1\\r');

    // the owner switches the Rex feature off: no list, the device turns Rex off
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { rex: { export: true, import: true } } });
    await feature('rex', false);
    expect(await listed(reg.device.id, 'rex')).toBeUndefined();
    await dev.next('device.settings', (m) => !m.integrations.rex.import && !m.integrations.rex.export);
    await feature('rex', true);
    await dev.close();
  });

  it('an older hive5-core (no `local_sessions_rex`) is marked outdated, has no live view and its Rex snapshot is ignored', async () => {
    const reg = await register();
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { rex: { export: false, import: true } } });
    const dev = new FakeDevice();
    await dev.connect(reg.token, ['seq', 'resume', 'approvals', 'steer', 'local_sessions', 'local_sessions_live']);
    await dev.next('device.settings');
    dev.send({ t: 'local.sessions', source: 'rex', available: true, sessions: [rexBlock], error: null });
    const d = await waitFor(async () => {
      const x = await listed(reg.device.id, 'rex');
      return x?.online ? x : null;
    });
    expect(d).toMatchObject({ outdated: true, live: false, sessions: [] });
    await dev.close();
  });
});
