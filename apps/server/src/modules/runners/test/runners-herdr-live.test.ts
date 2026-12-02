import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, HiveEventMap, LocalLiveAttachResponse, LocalSession, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

/** PLQ-470 (D38, docs/HIVE5-CORE.md §17.8): live view of / typing into herdr sessions through the server. */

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

const LIVE = ['seq', 'resume', 'approvals', 'steer', 'local_sessions', 'local_sessions_live'];

class FakeDevice {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string, features: string[] = LIVE): Promise<void> {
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

const agent: LocalSession = {
  id: 'herdr:hc:t5t',
  source: 'herdr',
  workspace: 'hc',
  herdrSession: 'hc',
  paneId: 't5t',
  workspaceId: 'sp1',
  tabId: 'tb1',
  agent: 'claude-code',
  title: 'May I delete the file?',
  status: 'blocked',
  cwd: '/Users/ewa/repo',
  focused: false,
};

type Delivered = { type: keyof HiveEventMap; payload: unknown; users: string[] };
const delivered: Delivered[] = [];

beforeAll(async () => {
  t = await createTestApp({ modules: ['runners'] });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ewa-live@example.com', 'Ewa');
  // herdr is an experimental feature, off by default (D46)
  await t.app.inject({ method: 'PUT', url: '/api/me/features/herdr', headers: t.bearer(owner.token), payload: { enabled: true } });
  other = await t.login('adam-live@example.com', 'Adam');
  t.bus.onAny((type, payload, meta) => {
    if (!type.startsWith('runner.local_live.')) return;
    const a = meta.audience;
    const users = a && !Array.isArray(a) && 'users' in a ? [...a.users] : [];
    delivered.push({ type, payload, users });
  });
});

afterAll(async () => {
  await t?.close();
});

/** a device of Ewa with the import on, connected, reporting one blocked agent */
async function readyDevice(features = LIVE): Promise<{ reg: RegisterDeviceResponse; dev: FakeDevice }> {
  const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'MacBook Ewy', os: 'macOS' })).body;
  await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { herdr: { export: false, import: true } });
  await api('POST', `/api/runners/devices/${reg.device.id}/shares`, owner.token, { userId: other.user.id });
  const dev = new FakeDevice();
  await dev.connect(reg.token, features);
  await dev.next('device.settings');
  dev.send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [agent], error: null });
  await waitFor(async () => {
    const r = (await api<{ devices: { deviceId: string; sessions: unknown[] }[] }>('GET', '/api/runners/local-sessions', owner.token)).body;
    return r.devices.find((d) => d.deviceId === reg.device.id)?.sessions.length;
  });
  return { reg, dev };
}

describe('herdr live view (PLQ-470)', () => {
  it('opens a view through the device, streams bytes to the owner only, relays typing and audits control', async () => {
    const { reg, dev } = await readyDevice();
    const url = `/api/runners/local-sessions/${reg.device.id}/live`;
    // the person the device is shared with cannot open (or type into) it
    expect((await api('POST', url, other.token, { sessionId: agent.id, mode: 'control' })).status).toBe(403);
    // only ids the device reported
    expect((await api('POST', url, owner.token, { sessionId: 'herdr:hc:t1', mode: 'control' })).status).toBe(404);

    const opening = api<LocalLiveAttachResponse>('POST', url, owner.token, { sessionId: agent.id, mode: 'control', cols: 100, rows: 30 });
    const ask = await dev.next('local.attach');
    expect(ask).toMatchObject({ sessionId: agent.id, mode: 'control', cols: 100, rows: 30 });
    dev.send({ t: 'local.attach.result', attachId: ask.attachId, flavor: 'core', cols: 100, rows: 30, resizable: true });
    const opened = await opening;
    expect(opened.status).toBe(200);
    expect(opened.body).toEqual({ attachId: ask.attachId, mode: 'control', flavor: 'core', cols: 100, rows: 30, resizable: true });
    const attachId = opened.body.attachId;

    // output from the device reaches only the owner
    dev.send({ t: 'local.output', attachId, seq: 1, dataBase64: Buffer.from('Delete? (y/n) ').toString('base64') });
    const out = await waitFor(() => delivered.find((d) => d.type === 'runner.local_live.output' && (d.payload as { attachId: string }).attachId === attachId));
    expect(out.users).toEqual([owner.user.id]);
    // a device's output for a view it does not own is ignored
    dev.send({ t: 'local.output', attachId: 'lv_unknown', seq: 1, dataBase64: 'eA==' });

    // typing: the person answers the agent's question; others cannot type
    expect((await api('POST', `${url}/${attachId}/input`, owner.token, { data: 't\r' })).status).toBe(200);
    expect((await dev.next('local.input')).data).toBe('t\r');
    expect((await api('POST', `${url}/${attachId}/input`, other.token, { data: 'n\r' })).status).toBe(403);
    expect((await api('POST', `${url}/${attachId}/input`, owner.token, { data: 'x'.repeat(16 * 1024 + 1) })).status).toBe(400);
    expect(dev.of('local.input')).toHaveLength(1);
    expect((await api('POST', `${url}/${attachId}/resize`, owner.token, { cols: 120, rows: 40 })).status).toBe(200);
    expect(await dev.next('local.resize')).toMatchObject({ attachId, cols: 120, rows: 40 });
    expect((await api('POST', `${url}/${attachId}/keepalive`, owner.token)).status).toBe(200);

    // closing ends it on the device; the audit has the session, never the text
    expect((await api('DELETE', `${url}/${attachId}`, owner.token)).status).toBe(200);
    expect((await dev.next('local.detach')).attachId).toBe(attachId);
    expect((await api('POST', `${url}/${attachId}/input`, owner.token, { data: 'x' })).status).toBe(404);
    const audit = await waitFor(async () => {
      const rows = await t.db<
        { action: string; data: Record<string, unknown> }[]
      >`SELECT action, data FROM audit_log WHERE target = ${reg.device.id} AND action LIKE 'runner.herdr.%' ORDER BY created_at`;
      return rows.length === 2 ? rows : null;
    });
    expect(audit.map((a) => a.action)).toEqual(['runner.herdr.control_started', 'runner.herdr.control_ended']);
    expect(audit[1]!.data).toMatchObject({ sessionId: agent.id, inputs: 1, bytes: 2, reason: 'closed' });
    expect(JSON.stringify(audit)).not.toContain('t\\r');
    await dev.close();
  });

  it('observe views never type; an end on the device or switching the import off reaches the page', async () => {
    const { reg, dev } = await readyDevice();
    const url = `/api/runners/local-sessions/${reg.device.id}/live`;
    const opening = api<LocalLiveAttachResponse>('POST', url, owner.token, { sessionId: agent.id });
    const ask = await dev.next('local.attach');
    expect(ask.mode).toBe('observe');
    dev.send({ t: 'local.attach.result', attachId: ask.attachId, flavor: 'legacy', cols: null, rows: null, resizable: false });
    const { attachId } = (await opening).body;
    expect((await api('POST', `${url}/${attachId}/input`, owner.token, { data: 't' })).status).toBe(409);
    expect(dev.of('local.input')).toHaveLength(0);
    dev.send({ t: 'local.detached', attachId, reason: 'exited' });
    const end = await waitFor(() => delivered.find((d) => d.type === 'runner.local_live.detached' && (d.payload as { attachId: string }).attachId === attachId));
    expect(end.payload).toEqual({ attachId, reason: 'exited' });

    // a second view, then the owner switches the import off
    const again = api<LocalLiveAttachResponse>('POST', url, owner.token, { sessionId: agent.id });
    const ask2 = await dev.next('local.attach', (m) => m.attachId !== attachId);
    dev.send({ t: 'local.attach.result', attachId: ask2.attachId, flavor: 'core', cols: 90, rows: 30, resizable: false });
    const second = (await again).body.attachId;
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { herdr: { export: false, import: false } });
    const off = await waitFor(() => delivered.find((d) => d.type === 'runner.local_live.detached' && (d.payload as { attachId: string }).attachId === second));
    expect(off.payload).toEqual({ attachId: second, reason: 'removed' });
    expect((await dev.next('local.detach', (m) => m.attachId === second)).attachId).toBe(second);
    await dev.close();
  });

  it('a device that cannot open the view, goes offline, or is too old falls back with a clear error', async () => {
    const { reg, dev } = await readyDevice();
    const url = `/api/runners/local-sessions/${reg.device.id}/live`;
    const failing = api<{ error: { message: string } }>('POST', url, owner.token, { sessionId: agent.id, mode: 'control' });
    const ask = await dev.next('local.attach');
    dev.send({ t: 'local.attach.result', attachId: ask.attachId, error: 'herdr unavailable', reason: 'herdr_unavailable' });
    const res = await failing;
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('herdr unavailable');

    const opening = api<LocalLiveAttachResponse>('POST', url, owner.token, { sessionId: agent.id });
    const ask2 = await dev.next('local.attach', (m) => m.attachId !== ask.attachId);
    dev.send({ t: 'local.attach.result', attachId: ask2.attachId, flavor: 'core', cols: 80, rows: 24, resizable: false });
    const { attachId } = (await opening).body;
    await dev.close();
    const gone = await waitFor(() => delivered.find((d) => d.type === 'runner.local_live.detached' && (d.payload as { attachId: string }).attachId === attachId));
    expect(gone.payload).toEqual({ attachId, reason: 'offline' });

    // an older runner (no `local_sessions_live`) keeps the read-only preview
    const old = await readyDevice(['seq', 'resume', 'approvals', 'steer', 'local_sessions']);
    const r = await api<{ error: { message: string } }>('POST', `/api/runners/local-sessions/${old.reg.device.id}/live`, owner.token, { sessionId: agent.id });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toContain('older hive5-core version');
    expect(old.dev.of('local.attach')).toHaveLength(0);
    await old.dev.close();
  });
});
