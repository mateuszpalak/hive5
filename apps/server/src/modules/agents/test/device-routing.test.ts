import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { payerBlockReason, type AgentsRuntimeResponse, type AuthTokenResponse, type PreferredDeviceResponse, type RegisterDeviceResponse, type RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-573 (D60): runs go only to the payer's own devices once the transitional server mode is off
 * (HIVE_LEGACY_SERVER_RUNTIME=0, the default): no device → blocked at once with "Hand off…"; an offline device → wait
 * with a deadline, then blocked; a preferred device first (d1); stored `server` values mean "no
 * choice"; "Move to the server" is refused. Fake provider plugin + fake /ws/runner devices.
 */

let t: TestApp;
let base: string;
let ola: AuthTokenResponse;
let jan: AuthTokenResponse;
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

const runOf = async (runId: string, token: string) => (await api<{ run: AgentRunDetails; events: PersistedRunEvent[] }>('GET', `/api/agents/runs/${runId}`, token)).body;
const finished = (runId: string, token: string) => waitFor(async () => ((await runOf(runId, token)).run.finishedAt ? runOf(runId, token) : null));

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
    this.ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.1.0-test', os: 'linux' }));
  }
  starts(): string[] {
    return this.messages.flatMap((m) => (m.t === 'run.start' ? [m.job.runId] : []));
  }
  done(runId: string): void {
    this.ws.send(JSON.stringify({ t: 'run.done', runId, status: 'succeeded', result: 'ok', error: null }));
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

const register = async (token: string, name: string) => (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', token, { name, os: 'linux' })).body;
const online = (token: string, id: string, want: boolean) =>
  waitFor(async () => (await api<{ devices: { id: string; online: boolean }[] }>('GET', '/api/runners/devices', token)).body.devices.find((d) => d.id === id)?.online === want);

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-device-routing-'));
  t = await createTestApp({
    modules: ['agents', 'runners'],
    env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir, HIVE_AGENT_RUNTIME: 'sdk', HIVE_LEGACY_SERVER_RUNTIME: '0', HIVE_LIMIT_PAUSE_SWEEP_MS: '100' },
  });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  ola = await t.login('ola@example.com', 'Ola');
  jan = await t.login('jan@example.com', 'Jan');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('server mode off (D60)', () => {
  it('reports the server mode as off', async () => {
    expect((await api<AgentsRuntimeResponse>('GET', '/api/agents/runtime', ola.token)).body.serverAgents).toBe(false);
  });

  it('blocks a run of a person without any device at once, with a reason that offers "Hand off…"', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', ola.token, { name: 'Nodevice' })).body.agent;
    expect(agent.runnerTarget).toBe('my-device');
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, jan.token, { prompt: 'hi' });
    expect(started.status).toBe(201);
    const done = await finished(started.body.run.id, jan.token);
    expect(done.run.status).toBe('failed');
    expect(done.run.error).toMatch(/no device to run it on/);
    expect(payerBlockReason(done.run.error)).toBe('no_runner');
  });

  it('runs on the preferred device first (d1), then on any online one, never on someone else', async () => {
    const a = await register(ola.token, 'Desk');
    const b = await register(ola.token, 'Laptop');
    const janDevice = await register(jan.token, 'Jan box');
    // only one's own device can be preferred
    expect((await api('PUT', '/api/runners/preferred-device', ola.token, { deviceId: janDevice.device.id })).status).toBe(400);
    expect((await api<PreferredDeviceResponse>('PUT', '/api/runners/preferred-device', ola.token, { deviceId: b.device.id })).body.deviceId).toBe(b.device.id);
    expect((await api<PreferredDeviceResponse>('GET', '/api/runners/preferred-device', ola.token)).body.deviceId).toBe(b.device.id);
    expect((await api<PreferredDeviceResponse>('GET', '/api/runners/preferred-device', jan.token)).body.deviceId).toBeNull();

    const [da, db, dj] = [new FakeDevice(), new FakeDevice(), new FakeDevice()];
    await da.connect(a.token);
    await db.connect(b.token);
    await dj.connect(janDevice.token);
    await online(ola.token, a.device.id, true);
    await online(ola.token, b.device.id, true);
    // a pre-D60 agent pinned to the server: with the server mode off that means "no choice"
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', ola.token, { name: 'Pinned', runnerTarget: 'server' })).body.agent;

    const first = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, ola.token, { prompt: 'one' })).body.run;
    expect(first.runner).toBe(`device:${b.device.id}`);
    await waitFor(async () => db.starts().includes(first.id));
    db.done(first.id);
    expect((await finished(first.id, ola.token)).run.status).toBe('succeeded');

    // an explicit `server` choice of an attended run is "no choice" too; the preferred one is offline → any online one
    await db.close();
    await online(ola.token, b.device.id, false);
    const second = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, ola.token, { prompt: 'two', runnerTarget: 'server' })).body.run;
    expect(second.runner).toBe(`device:${a.device.id}`);
    await waitFor(async () => da.starts().includes(second.id));
    da.done(second.id);
    await finished(second.id, ola.token);

    // Jan calls Ola's agent: it runs on Jan's device, never on Ola's (c1, the caller pays D9)
    const third = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, jan.token, { prompt: 'three' })).body.run;
    expect(third.runner).toBe(`device:${janDevice.device.id}`);
    await waitFor(async () => dj.starts().includes(third.id));
    dj.done(third.id);
    await finished(third.id, jan.token);
    expect(da.starts()).not.toContain(third.id);

    await da.close();
    await dj.close();
    await online(ola.token, a.device.id, false);
  });

  it('waits for an offline device, starts when one comes online, and is blocked after the deadline', async () => {
    const maria = await t.login('maria@example.com', 'Maria');
    const reg = await register(maria.token, 'Studio');
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', maria.token, { name: 'Waiter' })).body.agent;

    // offline: it waits for any of Maria's devices; "Move to the server" is refused
    const waiting = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, maria.token, { prompt: 'wait' })).body.run;
    await waitFor(async () => (await runOf(waiting.id, maria.token)).run.status === 'waiting_for_runner');
    expect((await runOf(waiting.id, maria.token)).run.runnerWaitUntil).toBeTruthy();
    const move = await api<{ error: { code: string } }>('POST', `/api/agents/runs/${waiting.id}/move-to-server`, maria.token);
    expect(move.status).toBe(409);
    expect(move.body.error.code).toBe('server_disabled');

    // the device connects: the runner is resolved again and the run starts there
    const dev = new FakeDevice();
    await dev.connect(reg.token);
    await waitFor(async () => dev.starts().includes(waiting.id));
    expect((await runOf(waiting.id, maria.token)).run.status).toBe('running');
    dev.done(waiting.id);
    await finished(waiting.id, maria.token);
    await dev.close();
    await online(maria.token, reg.device.id, false);

    // a second run waits; its deadline passes → blocked with "Hand off…" (a1)
    const late = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, maria.token, { prompt: 'late' })).body.run;
    await waitFor(async () => (await runOf(late.id, maria.token)).run.status === 'waiting_for_runner');
    await t.db`UPDATE agent_runs SET runner_wait_until = now() - interval '1 second' WHERE id = ${late.id}`;
    const blocked = await finished(late.id, maria.token);
    expect(blocked.run.status).toBe('failed');
    expect(blocked.run.error).toMatch(/came online within 30 minutes/);
    expect(payerBlockReason(blocked.run.error)).toBe('no_runner');
  });

  it('runs an unattended start only with the sandbox and always with the network restriction (b1)', async () => {
    const zofia = await t.login('zofia@example.com', 'Zofia');
    // the org lets runs reach the network directly: an unattended start is restricted anyway
    expect((await api('PUT', '/api/agents/egress', ola.token, { enforced: false, includeDefaults: true, allow: [], agentExtraDomains: false, agentFullAccess: false })).status).toBe(200);
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', ola.token, { name: 'Hooked', permissions: 'full' })).body.agent;
    const agents = t.services.get('agents');
    const webhook = { provenance: { kind: 'webhook' as const, onBehalfOfOwner: false } };

    // a device that reports no sandbox: refused for the webhook start, before anything runs
    const bare = await register(zofia.token, 'Bare');
    const ws1 = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${bare.token}` } });
    await new Promise<void>((resolve) => ws1.once('open', () => resolve()));
    ws1.send(
      JSON.stringify({
        t: 'hello',
        runnerVersion: '0.3.0',
        os: 'linux',
        protocol: 2,
        features: ['seq', 'resume', 'approvals', 'egress_proxy', 'egress_mcp'],
        sandbox: { kind: 'none', reason: 'test' },
      }),
    );
    await online(zofia.token, bare.device.id, true);
    const refused = await agents.runAgent(agent.id, { prompt: 'hook', actingUserId: zofia.user.id, runnerTarget: `device:${bare.device.id}`, context: webhook });
    const r1 = await refused.done;
    expect(r1.status).toBe('failed');
    expect(r1.error).toMatch(/working sandbox/);
    ws1.close();
    await online(zofia.token, bare.device.id, false);

    // a sandboxed device with the egress proxy: it runs, and the job carries the restriction
    const boxed = await register(zofia.token, 'Boxed');
    const messages: RunnerServerMessage[] = [];
    const ws2 = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${boxed.token}` } });
    ws2.on('message', (raw) => messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve) => ws2.once('open', () => resolve()));
    ws2.send(
      JSON.stringify({
        t: 'hello',
        runnerVersion: '0.3.0',
        os: 'linux',
        protocol: 2,
        features: ['seq', 'resume', 'approvals', 'egress_proxy', 'egress_mcp'],
        sandbox: { kind: 'bwrap', reason: null },
      }),
    );
    await online(zofia.token, boxed.device.id, true);
    const ran = await agents.runAgent(agent.id, { prompt: 'hook', actingUserId: zofia.user.id, runnerTarget: `device:${boxed.device.id}`, context: webhook });
    const start = await waitFor(async () => messages.find((m): m is Extract<RunnerServerMessage, { t: 'run.start' }> => m.t === 'run.start' && m.job.runId === ran.runId));
    expect(start.job.network).toMatchObject({ mode: 'proxy', includeDefaults: true });
    ws2.send(JSON.stringify({ t: 'run.done', runId: ran.runId, status: 'succeeded', result: 'ok', error: null }));
    expect((await ran.done).status).toBe('succeeded');
    // PLQ-577: the run page's chip shows the forced restriction, not the open org setting
    expect((await runOf(ran.runId, zofia.token)).run.network).toMatchObject({ access: 'allowlist', restricted: true, forced: true });

    // the same person's attended run in an unrestricted org: no restriction forced
    const attended = await agents.runAgent(agent.id, { prompt: 'me', actingUserId: zofia.user.id, runnerTarget: `device:${boxed.device.id}` });
    const start2 = await waitFor(async () => messages.find((m): m is Extract<RunnerServerMessage, { t: 'run.start' }> => m.t === 'run.start' && m.job.runId === attended.runId));
    expect(start2.job.network ?? null).toBeNull();
    ws2.send(JSON.stringify({ t: 'run.done', runId: attended.runId, status: 'succeeded', result: 'ok', error: null }));
    await attended.done;
    expect((await runOf(attended.runId, zofia.token)).run.network).toMatchObject({ restricted: false });
    expect((await runOf(attended.runId, zofia.token)).run.network).not.toHaveProperty('forced');
    ws2.close();
  });
});
