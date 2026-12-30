import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import WebSocket from 'ws';
import { RUNNER_RESUME_GRACE_MS } from '@hive/contracts';
import type { AgentApproval, AgentDetails, AgentRunDetails, AuthTokenResponse, PersistedRunEvent, RegisterDeviceResponse, RunnerServerMessage, RunnersService } from '@hive/contracts';
import { buildApp, type HiveApp } from '../../../app.ts';
import { loadConfig, type HiveConfig } from '../../../core/config.ts';
import { createLogger } from '../../../core/logger.ts';
import { createTestDatabase, dropDatabase } from '../../../../test/test-db.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

let config: HiveConfig;
let databaseUrl: string;
let pluginsDir: string;
let base: string;
let hive: HiveApp;
let url: string;
let user: AuthTokenResponse;

async function start(): Promise<void> {
  hive = await buildApp({ config, log: createLogger({ level: process.env['TEST_LOG_LEVEL'] ?? 'silent' }), modules: ['agents', 'runners'] });
  await hive.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = hive.app.server.address();
  url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}

async function api<T = unknown>(method: string, path: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await hive.app.inject({ method: method as 'GET', url: path, headers: { authorization: `Bearer ${user.token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });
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

const runOf = async (runId: string) => (await api<{ run: AgentRunDetails; events: PersistedRunEvent[]; approvals: AgentApproval[] }>('GET', `/api/agents/runs/${runId}`)).body;

async function connect(token: string, activeRuns: { runId: string; lastSeq: number }[]) {
  const messages: RunnerServerMessage[] = [];
  const ws = new WebSocket(`${url.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
  ws.on('message', (raw) => messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.2.0', protocol: 2, activeRuns: activeRuns.map((r) => ({ ...r, finished: false })) }));
  const next = <T extends RunnerServerMessage['t']>(t: T, pred: (m: Extract<RunnerServerMessage, { t: T }>) => boolean = () => true) =>
    waitFor(() => messages.find((m) => m.t === t && pred(m as Extract<RunnerServerMessage, { t: T }>)) as Extract<RunnerServerMessage, { t: T }> | undefined);
  return { ws, messages, next, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'hive-runner-restart-'));
  pluginsDir = await writeFakePlugins();
  databaseUrl = await createTestDatabase(inject('hiveTemplateDbUrl'));
  config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    ALLOW_DEV_LOGIN: '1',
    SESSION_SECRET: 'test-secret-test-secret-test-secret-123',
    HIVE_BASE_URL: 'http://localhost:3560',
    HIVE_DATA_DIR: join(base, 'data'),
    HIVE_WEB_DIST: 'does-not-exist',
    HIVE_PLUGINS_DIR: pluginsDir,
    HIVE_CATALOG_DIR: join(base, 'catalog'),
    LOG_LEVEL: 'silent',
  });
  await start();
  const res = await hive.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email: 'restart@example.com', name: 'Restart', client: 'desktop' } });
  user = res.json() as AuthTokenResponse;
  fakeState().connected = true;
});

afterAll(async () => {
  await hive?.close();
  await dropDatabase(databaseUrl);
  await rm(base, { recursive: true, force: true });
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('device runs across a server restart', () => {
  it('are adopted when the device resumes them, re-asking pending approvals, without duplicate events', async () => {
    const device = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', { name: 'Laptop', os: 'linux' })).body;
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Durable', runnerTarget: `device:${device.device.id}`, permissions: 'ask_first' })).body.agent;
    let dev = await connect(device.token, []);
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'Survive' })).body.run.id;
    await dev.next('run.start');
    dev.send({ t: 'run.event', runId, seq: 1, event: { type: 'message', text: 'one' } });
    dev.send({ t: 'run.approval.request', runId, seq: 2, requestId: 'r-1', tool: 'Bash', input: { command: 'make' }, title: 'Run command: make' });
    await dev.next('run.ack', (m) => m.seq === 2);
    await waitFor(async () => (await runOf(runId)).approvals.length === 1);

    await hive.close();
    await start();
    expect((await runOf(runId)).run.status).toBe('blocked');
    dev.ws.terminate();
    dev = await connect(device.token, [{ runId, lastSeq: 2 }]);
    const resume = await dev.next('run.resume', (m) => m.runId === runId);
    expect(resume).toMatchObject({ action: 'resume', lastSeq: 2 });
    const blocked = await waitFor(async () => {
      const r = await runOf(runId);
      return r.approvals.length === 1 && r.run.status === 'blocked' ? r : null;
    });
    expect((await api('POST', `/api/agents/approvals/${blocked.approvals[0]!.id}`, { decision: 'approve' })).status).toBe(200);
    expect((await dev.next('run.approval.decision', (m) => m.requestId === 'r-1')).decision).toBe('allow');

    dev.send({ t: 'run.event', runId, seq: 2, event: { type: 'message', text: 'duplikat' } });
    dev.send({ t: 'run.event', runId, seq: 3, event: { type: 'message', text: 'two' } });
    dev.send({ t: 'run.done', runId, seq: 4, status: 'succeeded', result: 'ok', error: null });
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'succeeded' ? r : null;
    });
    expect(done.events.filter((e) => e.type === 'message').map((e) => (e.data as { text: string }).text)).toEqual(['one', 'two']);
    dev.ws.close();
  });
});

type StopPoint = 'before the job is sent' | 'after the job is sent';

function holdRunnerStart(point: StopPoint) {
  const service = hive.services.get('runners') as RunnersService;
  const deviceRunner = service.deviceRunner.bind(service);
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  service.deviceRunner = (deviceId) => {
    const runner = deviceRunner(deviceId)!;
    return {
      ...runner,
      start: async (job, sink) => {
        const sent = point === 'after the job is sent' ? await runner.start(job, sink) : null;
        reached.resolve();
        await release.promise;
        return sent ?? runner.start(job, sink);
      },
    };
  };
  return { reached: reached.promise, release: release.resolve };
}

describe('a server stop between "running" and the end of the hand-over to the device (PLQ-937)', () => {
  type Dev = Awaited<ReturnType<typeof connect>>;
  let token: string;
  let agentId: string;
  let dev: Dev;

  beforeEach(async () => {
    const device = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', { name: 'Fresh', os: 'linux' })).body;
    token = device.token;
    agentId = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Fresh', runnerTarget: `device:${device.device.id}`, permissions: 'full' })).body.agent.id;
    dev = await connect(token, []);
    await dev.next('hello');
  });

  afterEach(() => dev.ws.terminate());

  const jobsOf = (d: Dev, runId: string) => d.messages.filter((m) => m.t === 'run.start' && m.job.runId === runId);
  const cancel = async (runId: string) => expect((await api('POST', `/api/agents/runs/${runId}/cancel`, {})).status).toBe(200);
  const validTokens = async (runId: string) => (await hive.db`SELECT 1 FROM agent_run_tokens WHERE run_id = ${runId} AND expires_at > now()`).length;

  async function startHeld(point: StopPoint) {
    const start = holdRunnerStart(point);
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, { prompt: 'Fresh' })).body.run.id;
    await start.reached;
    expect((await runOf(runId)).run.status).toBe('running');
    return { runId, release: start.release };
  }

  async function stopServer(release: () => void, whileStopping: () => Promise<void> = async () => {}) {
    const disconnected = new Promise((resolve) => dev.ws.once('close', resolve));
    const closed = hive.close();
    await disconnected;
    await whileStopping();
    release();
    await closed;
  }

  async function finish(runId: string) {
    dev.send({ t: 'run.done', runId, seq: 1, status: 'succeeded', result: 'ok', error: null });
    await waitFor(async () => (await runOf(runId)).run.status === 'succeeded');
  }

  it('starts the run again exactly once when the device never got the job', async () => {
    const { runId, release } = await startHeld('before the job is sent');
    await stopServer(release);
    expect(jobsOf(dev, runId)).toHaveLength(0);

    await start();
    expect((await runOf(runId)).run.status).toBe('waiting_for_runner');
    expect(await validTokens(runId)).toBe(0);
    dev = await connect(token, []);
    await dev.next('run.start', (m) => m.job.runId === runId);
    expect(await validTokens(runId)).toBe(1);
    await finish(runId);
    expect(jobsOf(dev, runId)).toHaveLength(1);
  });

  it('keeps the run on the device when the job was sent', async () => {
    const { runId, release } = await startHeld('after the job is sent');
    await dev.next('run.start', (m) => m.job.runId === runId);
    await stopServer(release);

    await start();
    expect((await runOf(runId)).run.status).toBe('running');
    dev = await connect(token, [{ runId, lastSeq: 0 }]);
    expect((await dev.next('run.resume', (m) => m.runId === runId)).action).toBe('resume');
    await finish(runId);
    expect(jobsOf(dev, runId)).toHaveLength(0);
  });

  it('fails a run whose job was sent but never reached the device', async () => {
    const { runId, release } = await startHeld('after the job is sent');
    await stopServer(release);

    const realSetTimeout = globalThis.setTimeout;
    const graceEnds: (() => void)[] = [];
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === RUNNER_RESUME_GRACE_MS) graceEnds.push(fn);
      return realSetTimeout(fn, ms);
    }) as typeof setTimeout);
    await start();
    timers.mockRestore();
    dev = await connect(token, []);
    await dev.next('hello');
    expect((await runOf(runId)).run.status).toBe('running');
    for (const end of graceEnds) end();
    await waitFor(async () => (await runOf(runId)).run.status === 'failed');
    expect(jobsOf(dev, runId)).toHaveLength(0);
  });

  it.each(['before the server stops', 'while the server stops'] as const)('ends an unsent run as cancelled when a person cancels it %s', async (moment) => {
    const { runId, release } = await startHeld('before the job is sent');
    if (moment === 'before the server stops') await cancel(runId);
    await stopServer(release, async () => {
      if (moment === 'while the server stops') await cancel(runId);
    });

    await start();
    expect((await runOf(runId)).run).toMatchObject({ status: 'cancelled', error: expect.stringMatching(/Cancelled by/) as string });
    dev = await connect(token, []);
    const next = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, { prompt: 'Next' })).body.run.id;
    await dev.next('run.start', (m) => m.job.runId === next);
    expect(jobsOf(dev, runId)).toHaveLength(0);
  });

  it.each(['before the server stops', 'while the server stops'] as const)('ends a sent run as cancelled and stops it on the device when a person cancels it %s', async (moment) => {
    const { runId, release } = await startHeld('after the job is sent');
    if (moment === 'before the server stops') await cancel(runId);
    await stopServer(release, async () => {
      if (moment === 'while the server stops') await cancel(runId);
    });

    await start();
    expect((await runOf(runId)).run).toMatchObject({ status: 'cancelled', error: expect.stringMatching(/Cancelled by/) as string });
    dev = await connect(token, [{ runId, lastSeq: 0 }]);
    expect((await dev.next('run.resume', (m) => m.runId === runId)).action).toBe('abandon');
  });

  it('refuses a device that connects while the server stops', async () => {
    const { runId, release } = await startHeld('before the job is sent');
    await stopServer(release, async () => {
      const early = new WebSocket(`${url.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
      expect(await new Promise((resolve) => early.once('close', resolve))).toBe(1001);
    });

    await start();
    expect((await runOf(runId)).run.status).toBe('waiting_for_runner');
  });

  it('keeps a run that waits for its offline device', async () => {
    dev.ws.terminate();
    await waitFor(async () => !(await hive.services.get('runners').devicesOf(user.user.id, await agentOrg())).some((d) => d.online));
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, { prompt: 'Later' })).body.run.id;
    await waitFor(async () => (await runOf(runId)).run.status === 'waiting_for_runner');
    await hive.close();
    await start();
    expect((await runOf(runId)).run.status).toBe('waiting_for_runner');
  });

  const agentOrg = async () => (await api<{ agent: AgentDetails }>('GET', `/api/agents/${agentId}`)).body.agent.orgId;
});
