import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AgentDetails, AgentRunDetails, AuthTokenResponse, Device, DevicesResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/** PLQ-554 (D53): the device sandbox settings, the job field, the device's report and the run record. */

let t: TestApp;
let base: string;
let owner: AuthTokenResponse;
let other: AuthTokenResponse;
let pluginsDir: string;
let catalogDir: string;

async function api<T = unknown>(method: string, url: string, token: string | null, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: token ? t.bearer(token) : {}, ...(payload !== undefined ? { payload: payload as object } : {}) });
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

class Dev {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string, hello: Record<string, unknown>): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.3.0', os: 'macos', protocol: 2, features: ['seq', 'resume', 'approvals', 'steer', 'sandbox_settings'], ...hello });
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  async next<T extends RunnerServerMessage['t']>(type: T): Promise<Extract<RunnerServerMessage, { t: T }>> {
    return waitFor(() => this.messages.find((m) => m.t === type) as Extract<RunnerServerMessage, { t: T }> | undefined);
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
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-runners-sandbox-'));
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('iga@example.com', 'Iga');
  other = await t.login('olek@example.com', 'Olek');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('device sandbox (PLQ-554, D53)', () => {
  it('is on by default; only the owner changes it; invalid paths are refused', async () => {
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'MacBook', os: 'macos' })).body;
    expect(reg.device.sandbox).toEqual({ enabled: true, paths: [] });
    expect(reg.device.sandboxStatus).toBeNull();
    const url = `/api/runners/devices/${reg.device.id}`;
    const settings = {
      enabled: true,
      paths: [
        { path: '~/datasets/', access: 'read' },
        { path: '/mnt/models', access: 'write' },
      ],
    };
    expect((await api('PATCH', url, other.token, { sandbox: settings })).status).not.toBe(200);
    for (const bad of ['~', '/', 'relative', '/a/../b']) {
      expect((await api('PATCH', url, owner.token, { sandbox: { enabled: true, paths: [{ path: bad, access: 'read' }] } })).status, bad).toBe(400);
    }
    const saved = await api<{ device: Device }>('PATCH', url, owner.token, { sandbox: settings });
    expect(saved.status).toBe(200);
    expect(saved.body.device.sandbox).toEqual({
      enabled: true,
      paths: [
        { path: '~/datasets', access: 'read' },
        { path: '/mnt/models', access: 'write' },
      ],
    });
    const list = (await api<DevicesResponse>('GET', '/api/runners/devices', owner.token)).body.devices;
    expect(list.find((d) => d.id === reg.device.id)?.sandbox?.paths).toHaveLength(2);
  });

  it('sends the settings with every job, shows the device report and records the run sandbox', async () => {
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'Mac mini', os: 'macos' })).body;
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { sandbox: { enabled: true, paths: [{ path: '~/data', access: 'read' }] } });
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Lokalny', runnerTarget: `device:${reg.device.id}`, permissions: 'full' })).body.agent;
    const dev = new Dev();
    await dev.connect(reg.token, { sandbox: { kind: 'seatbelt', reason: null } });
    await dev.next('hello');
    const status = await waitFor(async () => {
      const d = (await api<DevicesResponse>('GET', '/api/runners/devices', owner.token)).body.devices.find((x) => x.id === reg.device.id);
      return d?.sandboxStatus ?? null;
    });
    expect(status).toEqual({ kind: 'seatbelt', reason: null });

    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Lokalnie' })).body.run.id;
    const start = await dev.next('run.start');
    expect(start.job.sandbox).toEqual({ enabled: true, readPaths: ['~/data'], writePaths: [] });
    dev.send({ t: 'run.accepted', runId, sandbox: 'seatbelt' });
    const run = await waitFor(async () => {
      const r = (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, owner.token)).body.run;
      return r.sandbox ? r : null;
    });
    expect(run.sandbox).toBe('seatbelt');
    dev.send({ t: 'run.done', runId, status: 'succeeded', result: 'ok', error: null, seq: 1 });
    await waitFor(async () => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, owner.token)).body.run.status === 'succeeded');
    await dev.close();
    // offline: no report
    const after = await waitFor(async () => {
      const d = (await api<DevicesResponse>('GET', '/api/runners/devices', owner.token)).body.devices.find((x) => x.id === reg.device.id);
      return d && !d.online ? d : null;
    });
    expect(after.sandboxStatus).toBeNull();
  });

  it('an unknown sandbox value from a device is not recorded', async () => {
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'Linux box', os: 'linux' })).body;
    await api('PATCH', `/api/runners/devices/${reg.device.id}`, owner.token, { sandbox: { enabled: false, paths: [] } });
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Linux', runnerTarget: `device:${reg.device.id}`, permissions: 'full' })).body.agent;
    const dev = new Dev();
    await dev.connect(reg.token, { os: 'linux', sandbox: { kind: 'none', reason: 'bubblewrap (bwrap) is not installed' } });
    await dev.next('hello');
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'x' })).body.run.id;
    const start = await dev.next('run.start');
    expect(start.job.sandbox).toEqual({ enabled: false, readPaths: [], writePaths: [] });
    dev.send({ t: 'run.accepted', runId, sandbox: 'container' });
    dev.send({ t: 'run.done', runId, status: 'succeeded', result: 'ok', error: null, seq: 1 });
    const run = await waitFor(async () => {
      const r = (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, owner.token)).body.run;
      return r.status === 'succeeded' ? r : null;
    });
    expect(run.sandbox ?? null).toBeNull();
    await dev.close();
  });
});
