import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type {
  AuthTokenResponse,
  Device,
  DeviceLocalSessions,
  HiveEventMap,
  LocalLiveAttachResponse,
  LocalSession,
  LocalSessionsResponse,
  RegisterDeviceResponse,
  RunnerServerMessage,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

/**
 * PLQ-544 (D54, docs/HIVE5-CORE.md §17.9): Orca next to herdr. Local sessions are kept per device
 * **and per tool** (one tool's snapshot never replaces another's), the routes take `source`, Orca
 * is behind its own experimental feature, owner only. PLQ-545: the export switch is stored and a
 * device with `local_sessions_orca_live` gets live views with the D38 limits and audit.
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

const ORCA_DEVICE = ['seq', 'resume', 'approvals', 'steer', 'local_sessions', 'local_sessions_live', 'local_sessions_orca'];
const ORCA_LIVE_DEVICE = [...ORCA_DEVICE, 'local_sessions_orca_live'];

class FakeDevice {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string, features: string[] = ORCA_DEVICE): Promise<void> {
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
  of<T extends RunnerServerMessage['t']>(type: T): Extract<RunnerServerMessage, { t: T }>[] {
    return this.messages.filter((m) => m.t === type) as Extract<RunnerServerMessage, { t: T }>[];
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

const orcaTerm: LocalSession = {
  id: 'orca:local:term_25e1785c-2e01-455a-84a7-60ab1c48f10f',
  source: 'orca',
  workspace: 'local',
  paneId: 'term_25e1785c-2e01-455a-84a7-60ab1c48f10f',
  workspaceId: 'shop',
  tabId: 'tab-claude',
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
  owner = await t.login('ewa-orca@example.com', 'Ewa');
  other = await t.login('adam-orca@example.com', 'Adam');
  t.bus.onAny((type, payload, meta) => {
    if (!type.startsWith('runner.local_live.')) return;
    const a = meta.audience;
    const users = a && !Array.isArray(a) && 'users' in a ? [...a.users] : [];
    delivered.push({ type, payload, users });
  });
});

type Delivered = { type: keyof HiveEventMap; payload: unknown; users: string[] };
const delivered: Delivered[] = [];

afterAll(async () => {
  await t?.close();
});

async function feature(id: 'herdr' | 'orca', enabled: boolean | null, token = owner.token): Promise<void> {
  await t.app.inject({ method: 'PUT', url: `/api/me/features/${id}`, headers: t.bearer(token), payload: { enabled } });
}

async function register(): Promise<RegisterDeviceResponse> {
  return (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'Laptop Ewy', os: 'Linux' })).body;
}

async function listed(deviceId: string, source?: 'herdr' | 'orca', token = owner.token): Promise<DeviceLocalSessions | undefined> {
  const r = await api<LocalSessionsResponse>('GET', `/api/runners/local-sessions${source ? `?source=${source}` : ''}`, token);
  return r.body.devices.find((d) => d.deviceId === deviceId);
}

describe('Orca integration (PLQ-544)', () => {
  it('is off by default and refused while its experimental feature is off (D54)', async () => {
    const reg = await register();
    expect(reg.device.integrations?.orca).toEqual({ export: false, import: false });
    const patched = await api<{ error: { key: string } }>('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { orca: { export: false, import: true } } });
    expect(patched.status).toBe(400);
    expect(patched.body.error.key).toBe('orcaIntegrationOff');
    expect((await api<LocalSessionsResponse>('GET', '/api/runners/local-sessions?source=orca', owner.token)).body.devices).toEqual([]);
    expect((await api('GET', '/api/runners/local-sessions?source=nope', owner.token)).status).toBe(400);
  });

  it('keeps herdr and Orca sessions apart per device, serves each with `source`, owner only', async () => {
    await feature('herdr', true);
    await feature('orca', true);
    const reg = await register();
    // PLQ-545: both directions are stored as switched
    const patched = await api<{ device: Device }>('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, {
      integrations: { herdr: { export: false, import: true }, orca: { export: true, import: true } },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.device.integrations?.orca).toEqual({ export: true, import: true });
    await api('POST', `/api/runners/devices/${reg.device.id}/shares`, owner.token, { userId: other.user.id });

    const dev = new FakeDevice();
    await dev.connect(reg.token);
    const settings = await dev.next('device.settings');
    expect(settings.integrations).toEqual({ herdr: { export: false, import: true }, orca: { export: true, import: true }, rex: { export: false, import: false } });

    dev.send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [herdrPane], error: null });
    dev.send({ t: 'local.sessions', source: 'orca', available: true, sessions: [orcaTerm], error: null, version: '1.4.269' });
    const orca = await waitFor(async () => {
      const d = await listed(reg.device.id, 'orca');
      return d && d.sessions.length > 0 ? d : null;
    });
    expect(orca).toMatchObject({ source: 'orca', available: true, version: '1.4.269', live: false, outdated: false });
    expect(orca.sessions.map((s) => s.id)).toEqual([orcaTerm.id]);
    expect(orca.sessions[0]!.herdrSession).toBeUndefined();
    // herdr (no `source` = herdr, older clients) still has its own session: Orca did not replace it
    const herdr = await listed(reg.device.id);
    expect(herdr?.source).toBe('herdr');
    expect(herdr?.sessions.map((s) => s.id)).toEqual([herdrPane.id]);
    expect(herdr?.live).toBe(true);

    // a later herdr snapshot leaves Orca's as it was, and vice versa
    dev.send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [], error: null });
    await waitFor(async () => (await listed(reg.device.id, 'herdr'))?.sessions.length === 0);
    expect((await listed(reg.device.id, 'orca'))?.sessions).toHaveLength(1);
    // a session of another tool inside a snapshot is dropped
    dev.send({ t: 'local.sessions', source: 'orca', available: true, sessions: [orcaTerm, herdrPane], error: null, version: '1.4.269' });
    await new Promise((r) => setTimeout(r, 100));
    expect((await listed(reg.device.id, 'orca'))?.sessions.map((s) => s.source)).toEqual(['orca']);

    // the preview reads through the device, for a session of that tool only
    const screen = await api<{ text: string }>('GET', `/api/runners/local-sessions/${reg.device.id}/screen?source=orca&sessionId=${encodeURIComponent(orcaTerm.id)}`, owner.token);
    expect(screen.status).toBe(200);
    expect(screen.body.text).toBe(`screen of ${orcaTerm.id}`);
    const wrongTool = await api('GET', `/api/runners/local-sessions/${reg.device.id}/screen?sessionId=${encodeURIComponent(orcaTerm.id)}`, owner.token);
    expect(wrongTool.status).toBe(404);
    // the device is shared, its owner's Orca is not (D12)
    expect(await listed(reg.device.id, 'orca', other.token)).toBeUndefined();
    const foreign = await api('GET', `/api/runners/local-sessions/${reg.device.id}/screen?source=orca&sessionId=${encodeURIComponent(orcaTerm.id)}`, other.token);
    expect(foreign.status).toBe(403);
    // a device without `local_sessions_orca_live` has no live view of an Orca session (read-only preview)
    const liveTry = await api<{ error: { key: string } }>('POST', `/api/runners/local-sessions/${reg.device.id}/live`, owner.token, { sessionId: orcaTerm.id });
    expect(liveTry.status).toBe(400);
    expect(liveTry.body.error.key).toBe('orcaLiveNotSupported');

    // the owner switches the Orca feature off: no list, no preview, the device turns Orca off
    await feature('orca', false);
    expect(await listed(reg.device.id, 'orca')).toBeUndefined();
    const off = await api<{ error: { key: string } }>('GET', `/api/runners/local-sessions/${reg.device.id}/screen?source=orca&sessionId=${encodeURIComponent(orcaTerm.id)}`, owner.token);
    expect(off.body.error.key).toBe('orcaIntegrationOff');
    await dev.next('device.settings', (m) => !m.integrations.orca.import && m.integrations.herdr.import);
    await feature('orca', true);
    await dev.close();
  });

  it('an older hive5-core (no `local_sessions_orca`) is marked outdated and its Orca snapshot is ignored', async () => {
    const reg = await register();
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { orca: { export: false, import: true } } });
    const dev = new FakeDevice();
    await dev.connect(reg.token, ['seq', 'resume', 'approvals', 'steer', 'local_sessions']);
    await dev.next('device.settings');
    dev.send({ t: 'local.sessions', source: 'orca', available: true, sessions: [orcaTerm], error: null });
    const d = await waitFor(async () => {
      const x = await listed(reg.device.id, 'orca');
      return x?.online ? x : null;
    });
    expect(d.outdated).toBe(true);
    expect(d.sessions).toEqual([]);
    await dev.close();
  });

  it('forgets a device’s sessions of every tool when it disconnects', async () => {
    const reg = await register();
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { herdr: { export: false, import: true }, orca: { export: false, import: true } } });
    const dev = new FakeDevice();
    await dev.connect(reg.token);
    await dev.next('device.settings');
    dev.send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [herdrPane], error: null });
    dev.send({ t: 'local.sessions', source: 'orca', available: true, sessions: [orcaTerm], error: null });
    await waitFor(async () => (await listed(reg.device.id, 'orca'))?.sessions.length === 1);
    await dev.close();
    await waitFor(async () => (await listed(reg.device.id, 'orca'))?.online === false);
    expect((await listed(reg.device.id, 'orca'))?.sessions).toEqual([]);
    expect((await listed(reg.device.id, 'herdr'))?.sessions).toEqual([]);
  });

  it('opens a live Orca view on a device that relays it, with the D38 limits and audit (PLQ-545)', async () => {
    const reg = await register();
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { herdr: { export: false, import: true }, orca: { export: false, import: true } } });
    await api('POST', `/api/runners/devices/${reg.device.id}/shares`, owner.token, { userId: other.user.id });
    const dev = new FakeDevice();
    await dev.connect(reg.token, ORCA_LIVE_DEVICE);
    await dev.next('device.settings');
    dev.send({ t: 'local.sessions', source: 'orca', available: true, sessions: [orcaTerm], error: null, version: '1.4.269' });
    const d = await waitFor(async () => {
      const x = await listed(reg.device.id, 'orca');
      return x && x.sessions.length > 0 ? x : null;
    });
    expect(d.live).toBe(true);

    const url = `/api/runners/local-sessions/${reg.device.id}/live`;
    // the person the device is shared with cannot open it; only ids the device reported
    expect((await api('POST', url, other.token, { sessionId: orcaTerm.id, mode: 'control' })).status).toBe(403);
    expect((await api('POST', url, owner.token, { sessionId: 'orca:local:term_other', mode: 'control' })).status).toBe(404);

    const opening = api<LocalLiveAttachResponse>('POST', url, owner.token, { sessionId: orcaTerm.id, mode: 'control', cols: 100, rows: 30 });
    const ask = await dev.next('local.attach');
    // Orca keeps its terminal's size
    expect(ask).toMatchObject({ sessionId: orcaTerm.id, mode: 'control', keepSize: true });
    dev.send({ t: 'local.attach.result', attachId: ask.attachId, flavor: 'legacy', cols: null, rows: null, resizable: false });
    const opened = await opening;
    expect(opened.status).toBe(200);
    expect(opened.body).toEqual({ attachId: ask.attachId, mode: 'control', flavor: 'legacy', cols: null, rows: null, resizable: false });
    const attachId = opened.body.attachId;
    dev.send({ t: 'local.output', attachId, seq: 1, dataBase64: Buffer.from('Proceed? 1. Yes').toString('base64') });
    const out = await waitFor(() => delivered.find((x) => x.type === 'runner.local_live.output' && (x.payload as { attachId: string }).attachId === attachId));
    expect(out.users).toEqual([owner.user.id]);

    // typing: the owner's keys only, size-limited
    expect((await api('POST', `${url}/${attachId}/input`, owner.token, { data: '1\r' })).status).toBe(200);
    expect((await dev.next('local.input')).data).toBe('1\r');
    expect((await api('POST', `${url}/${attachId}/input`, other.token, { data: '2\r' })).status).toBe(403);
    expect((await api('POST', `${url}/${attachId}/input`, owner.token, { data: 'x'.repeat(16 * 1024 + 1) })).status).toBe(400);
    expect(dev.of('local.input')).toHaveLength(1);
    expect((await api('POST', `${url}/${attachId}/keepalive`, owner.token)).status).toBe(200);

    // switching herdr's import off leaves the Orca view open; Orca's ends it
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { herdr: { export: false, import: false } } });
    await new Promise((r) => setTimeout(r, 100));
    expect(delivered.some((x) => x.type === 'runner.local_live.detached' && (x.payload as { attachId: string }).attachId === attachId)).toBe(false);
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { integrations: { orca: { export: false, import: false } } });
    const off = await waitFor(() => delivered.find((x) => x.type === 'runner.local_live.detached' && (x.payload as { attachId: string }).attachId === attachId));
    expect(off.payload).toEqual({ attachId, reason: 'removed' });

    // the audit names the tool and counts the input, never its text (D38)
    const audit = await waitFor(async () => {
      const rows = await t.db<
        { action: string; data: Record<string, unknown> }[]
      >`SELECT action, data FROM audit_log WHERE target = ${reg.device.id} AND action LIKE 'runner.orca.control%' ORDER BY created_at`;
      return rows.length === 2 ? rows : null;
    });
    expect(audit.map((a) => a.action)).toEqual(['runner.orca.control_started', 'runner.orca.control_ended']);
    expect(audit[1]!.data).toMatchObject({ sessionId: orcaTerm.id, inputs: 1, bytes: 2, reason: 'removed' });
    expect(JSON.stringify(audit)).not.toContain('1\\r');
    await dev.close();
  });
});
