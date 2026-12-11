import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AgentRunContext, AuthTokenResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { buildApp, type HiveApp } from '../../../app.ts';
import { createLogger } from '../../../core/logger.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { SLOT_QUEUED_NOTE } from '../run/queue.ts';
import type { AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';

let t: TestApp;
let owner: AuthTokenResponse;
let pluginsDir: string;
let catalogDir: string;

const MODULES = ['agents', 'runners'];

async function api<T = unknown>(app: HiveApp, method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await app.app.inject({ method: method as 'GET', url, headers: t.bearer(owner.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 8000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const runOf = async (runId: string, app: HiveApp = t) => (await api<{ run: AgentRunDetails; events: PersistedRunEvent[] }>(app, 'GET', `/api/agents/runs/${runId}`)).body;
const statusIs = (runId: string, status: AgentRunDetails['status'], app: HiveApp = t) => waitFor(async () => ((await runOf(runId, app)).run.status === status ? (await runOf(runId, app)).run : null));

function baseOf(app: HiveApp): string {
  const addr = app.app.server.address();
  return `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}

class FakeCore {
  readonly starts: string[] = [];
  readonly messages: RunnerServerMessage[] = [];
  readonly active = new Set<string>();
  ws!: WebSocket;
  readonly max: number;
  readonly announce: boolean;
  constructor(max: number, announce: boolean) {
    this.max = max;
    this.announce = announce;
  }
  async connect(app: HiveApp, token: string, activeRuns: string[] = []): Promise<void> {
    for (const id of activeRuns) this.active.add(id);
    this.ws = new WebSocket(`${baseOf(app)}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.#onMessage(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({
      t: 'hello',
      runnerVersion: '0.1.0-test',
      os: 'linux',
      protocol: 2,
      features: [],
      activeRuns: activeRuns.map((runId) => ({ runId, lastSeq: 0, finished: false })),
      ...(this.announce ? { maxConcurrentRuns: this.max } : {}),
    });
  }
  #onMessage(msg: RunnerServerMessage): void {
    this.messages.push(msg);
    if (msg.t !== 'run.start') return;
    if (this.active.size >= this.max) {
      this.send({ t: 'run.rejected', runId: msg.job.runId, code: 'busy', message: 'The device is already running the maximum number of runs' });
      return;
    }
    this.active.add(msg.job.runId);
    this.starts.push(msg.job.runId);
    this.send({ t: 'run.accepted', runId: msg.job.runId });
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  finish(runId: string): void {
    this.active.delete(runId);
    this.send({ t: 'run.done', runId, status: 'succeeded', result: 'Done', error: null });
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

async function device(name: string): Promise<RegisterDeviceResponse> {
  return (await api<RegisterDeviceResponse>(t, 'POST', '/api/runners/devices', { name, os: 'linux' })).body;
}

async function agentNamed(name: string): Promise<AgentDetails> {
  return (await api<{ agent: AgentDetails }>(t, 'POST', '/api/agents', { name, runnerTarget: 'my-device', permissions: 'full' })).body.agent;
}

async function start(agent: AgentDetails, deviceId: string, prompt: string, context: AgentRunContext = { workflowRunId: crypto.randomUUID() }): Promise<string> {
  const handle = await t.services.agents.runAgent(agent.id, { prompt, actingUserId: owner.user.id, context, runnerTarget: `device:${deviceId}` });
  await waitFor(async () => ['running', 'waiting_for_runner', 'failed'].includes((await runOf(handle.runId)).run.status));
  return handle.runId;
}

const limitAt = (usedPercent: number) =>
  t.services.get('providers').recordLimits(owner.user.id, 'claude', {
    provider: 'claude',
    windows: [{ id: 'five_hour', label: '5 hours', usedPercent, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
    fetchedAt: new Date().toISOString(),
    stale: false,
  });

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-run-queue-catalog-'));
  t = await createTestApp({ modules: MODULES, env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  owner = await t.login('queue@example.com', 'Queue');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('runs queued at the device limit (D99)', () => {
  it('queues workflow and task runs at the limit and starts them in order when a slot frees', async () => {
    const reg = await device('Two slots');
    const core = new FakeCore(2, true);
    await core.connect(t, reg.token);
    const agent = await agentNamed('Queue in order');
    const a = await start(agent, reg.device.id, 'first');
    const b = await start(agent, reg.device.id, 'second', { taskId: crypto.randomUUID() });
    const c = await start(agent, reg.device.id, 'third');
    const d = await start(agent, reg.device.id, 'fourth', { automationId: crypto.randomUUID() });
    await waitFor(async () => core.starts.length === 2);
    expect(core.starts).toEqual([a, b]);
    const third = await runOf(c);
    expect(third.run).toMatchObject({ status: 'waiting_for_runner', runnerWaitReason: 'busy', queuePosition: 1 });
    expect(third.events.some((e) => e.data.type === 'thinking' && e.data.text === SLOT_QUEUED_NOTE)).toBe(true);
    expect(new Date(third.run.runnerWaitUntil!).getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
    expect((await runOf(d)).run).toMatchObject({ status: 'waiting_for_runner', runnerWaitReason: 'busy', queuePosition: 2 });
    expect(core.messages.filter((m) => m.t === 'run.start').map((m) => (m.t === 'run.start' ? m.job.runId : null))).toEqual([a, b]);

    core.finish(a);
    await statusIs(a, 'succeeded');
    await waitFor(async () => core.starts.length === 3);
    expect(core.starts[2]).toBe(c);
    await statusIs(c, 'running');
    expect((await runOf(d)).run).toMatchObject({ status: 'waiting_for_runner', queuePosition: 1 });

    core.finish(b);
    await waitFor(async () => core.starts.length === 4);
    expect(core.starts[3]).toBe(d);
    core.finish(c);
    core.finish(d);
    await statusIs(d, 'succeeded');
    await core.close();
  });

  it('a busy answer from the device queues the run, while a chat run keeps failing as before', async () => {
    const reg = await device('Unknown limit');
    const core = new FakeCore(1, false);
    await core.connect(t, reg.token);
    const agent = await agentNamed('Busy answer');
    const a = await start(agent, reg.device.id, 'first');
    const b = await start(agent, reg.device.id, 'second');
    await waitFor(async () => (await runOf(b)).run.runnerWaitReason === 'busy');
    expect((await runOf(b)).run.status).toBe('waiting_for_runner');
    const chat = await start(agent, reg.device.id, 'from chat', {});
    const failed = await statusIs(chat, 'failed');
    expect(failed.error).toMatch(/busy/);

    core.finish(a);
    await waitFor(async () => core.starts.includes(b));
    await statusIs(b, 'running');
    core.finish(b);
    await statusIs(b, 'succeeded');
    await core.close();
  });

  it('a queued run can be cancelled; it never reaches the device and the next one moves up', async () => {
    const reg = await device('Cancel');
    const core = new FakeCore(1, true);
    await core.connect(t, reg.token);
    const agent = await agentNamed('Cancel queued');
    const a = await start(agent, reg.device.id, 'first');
    const b = await start(agent, reg.device.id, 'second');
    const c = await start(agent, reg.device.id, 'third');
    expect((await runOf(c)).run.queuePosition).toBe(2);
    expect((await api(t, 'POST', `/api/agents/runs/${b}/cancel`)).status).toBe(200);
    await statusIs(b, 'cancelled');
    expect((await runOf(c)).run.queuePosition).toBe(1);
    core.finish(a);
    await waitFor(async () => core.starts.includes(c));
    expect(core.starts).toEqual([a, c]);
    core.finish(c);
    await statusIs(c, 'succeeded');
    await core.close();
  });

  it('checks the payer limit again when a queued run actually starts (D9)', async () => {
    const reg = await device('Payer');
    const core = new FakeCore(1, true);
    await core.connect(t, reg.token);
    const agent = await agentNamed('Payer at start');
    const a = await start(agent, reg.device.id, 'first');
    const b = await start(agent, reg.device.id, 'second');
    await limitAt(100);
    core.finish(a);
    const failed = await statusIs(b, 'failed');
    expect(failed.error).toMatch(/used up/);
    expect(core.starts).toEqual([a]);
    await limitAt(10);
    await core.close();
  });

  it('keeps the queue across a server restart and does not start work that already started again', async () => {
    const reg = await device('Restart');
    const core = new FakeCore(1, true);
    await core.connect(t, reg.token);
    const agent = await agentNamed('Restart queue');
    const a = await start(agent, reg.device.id, 'first');
    const b = await start(agent, reg.device.id, 'second');
    expect((await runOf(b)).run).toMatchObject({ status: 'waiting_for_runner', runnerWaitReason: 'busy' });
    await core.close();

    const next = await buildApp({ config: t.config, log: createLogger({ level: 'silent' }), modules: MODULES });
    try {
      await next.app.listen({ host: '127.0.0.1', port: 0 });
      expect((await runOf(b, next)).run).toMatchObject({ status: 'waiting_for_runner', runnerWaitReason: 'busy', queuePosition: 1 });
      const again = new FakeCore(1, true);
      await again.connect(next, reg.token, [a]);
      await waitFor(async () => again.messages.some((m) => m.t === 'run.resume' && m.runId === a && m.action === 'resume'));
      await new Promise((r) => setTimeout(r, 200));
      expect(again.starts).toEqual([]);
      expect((await runOf(a, next)).run.status).toBe('running');
      expect((await runOf(b, next)).run).toMatchObject({ status: 'waiting_for_runner', runnerWaitReason: 'busy' });
      again.finish(a);
      await waitFor(async () => again.starts.includes(b));
      await statusIs(b, 'running', next);
      again.finish(b);
      await statusIs(b, 'succeeded', next);
      await again.close();
    } finally {
      await next.close();
    }
  });
});
