import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, LocalLiveAttachResponse, LocalSession, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

/**
 * PLQ-470 (D38): a live view the page stops renewing ends on the server and on the device: the
 * device then gives a herdr core pane its own size back (tested in crates/hive5-core). A phone's
 * `keepSize` reaches the device.
 */

// a short lease for this file only (read when the module registers)
process.env['HIVE_RUNNER_LIVE_LEASE_MS'] = '300';

let t: TestApp;
let base: string;
let owner: AuthTokenResponse;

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

const agent: LocalSession = {
  id: 'herdr:hc:t5t',
  source: 'herdr',
  herdrSession: 'hc',
  paneId: 't5t',
  workspaceId: '',
  tabId: '',
  agent: 'claude-code',
  title: 'Zgoda?',
  status: 'blocked',
  cwd: null,
  focused: false,
};

const detached: { attachId: string; reason: string }[] = [];

beforeAll(async () => {
  t = await createTestApp({ modules: ['runners'] });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ewa-lease@example.com', 'Ewa');
  // herdr is an experimental feature, off by default (D44)
  await t.app.inject({ method: 'PUT', url: '/api/me/features/herdr', headers: t.bearer(owner.token), payload: { enabled: true } });
  t.bus.on('runner.local_live.detached', (p) => void detached.push(p));
});

afterAll(async () => {
  delete process.env['HIVE_RUNNER_LIVE_LEASE_MS'];
  await t?.close();
});

describe('herdr live view lease (PLQ-470)', () => {
  it('ends a view without keep-alives on the device (timeout path) and passes keepSize through', async () => {
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'Ewa phone', os: 'macOS' })).body;
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { herdr: { export: false, import: true } });
    const messages: RunnerServerMessage[] = [];
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${reg.token}` } });
    ws.on('message', (raw) => messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const send = (m: unknown) => ws.send(JSON.stringify(m));
    send({ t: 'hello', runnerVersion: '0.2.0', os: 'macOS', protocol: 2, features: ['seq', 'resume', 'approvals', 'steer', 'local_sessions', 'local_sessions_live'], activeRuns: [] });
    await waitFor(() => messages.some((m) => m.t === 'device.settings'));
    send({ t: 'local.sessions', source: 'herdr', available: true, sessions: [agent], error: null });
    await waitFor(async () => (await api<{ devices: { sessions: unknown[] }[] }>('GET', '/api/runners/local-sessions', owner.token)).body.devices[0]?.sessions.length);

    const opening = api<LocalLiveAttachResponse>('POST', `/api/runners/local-sessions/${reg.device.id}/live`, owner.token, { sessionId: agent.id, mode: 'control', keepSize: true });
    const ask = await waitFor(() => messages.find((m): m is Extract<RunnerServerMessage, { t: 'local.attach' }> => m.t === 'local.attach'));
    expect(ask).toMatchObject({ mode: 'control', keepSize: true });
    send({ t: 'local.attach.result', attachId: ask.attachId, flavor: 'core', cols: 100, rows: 30, resizable: false });
    const { attachId } = (await opening).body;

    // no keep-alive: the server ends the view and tells the device to detach (it restores the size)
    const detach = await waitFor(() => messages.find((m) => m.t === 'local.detach' && m.attachId === attachId), 3000);
    expect(detach).toBeTruthy();
    expect(await waitFor(() => detached.find((d) => d.attachId === attachId))).toEqual({ attachId, reason: 'expired' });
    const audit = await waitFor(async () => {
      const rows = await t.db<{ action: string; data: { reason?: string } }[]>`SELECT action, data FROM audit_log WHERE target = ${reg.device.id} AND action = 'runner.herdr.control_ended'`;
      return rows[0];
    });
    expect(audit.data.reason).toBe('expired');
    ws.close();
  });
});
