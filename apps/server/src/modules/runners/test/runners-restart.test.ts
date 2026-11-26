import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { buildApp, type HiveApp } from '../../../app.ts';
import { loadConfig, type HiveConfig } from '../../../core/config.ts';
import { createLogger } from '../../../core/logger.ts';
import { createTestDatabase, dropDatabase } from '../../../../test/test-db.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails, PersistedRunEvent } from '../../agents/types.ts';
import { fakeState, writeFakePlugins } from '../../agents/test/fake-provider.ts';

/** HIVE-CORE.md §10.4: a device keeps running across a hive-server restart and the new process adopts the run. */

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
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Trwały', runnerTarget: `device:${device.device.id}`, permissions: 'ask_first' })).body.agent;
    let dev = await connect(device.token, []);
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'Przetrwaj' })).body.run.id;
    await dev.next('run.start');
    dev.send({ t: 'run.event', runId, seq: 1, event: { type: 'message', text: 'jeden' } });
    dev.send({ t: 'run.approval.request', runId, seq: 2, requestId: 'r-1', tool: 'Bash', input: { command: 'make' }, title: 'Uruchomienie polecenia: make' });
    await dev.next('run.ack', (m) => m.seq === 2);
    await waitFor(async () => (await runOf(runId)).approvals.length === 1);

    // hive-server restarts; the device keeps the run and reconnects
    await hive.close();
    await start();
    expect((await runOf(runId)).run.status).toBe('blocked');
    dev.ws.terminate();
    dev = await connect(device.token, [{ runId, lastSeq: 2 }]);
    const resume = await dev.next('run.resume', (m) => m.runId === runId);
    expect(resume).toMatchObject({ action: 'resume', lastSeq: 2 });
    // the approval is asked again (new request) and decided by the requester
    const blocked = await waitFor(async () => {
      const r = await runOf(runId);
      return r.approvals.length === 1 && r.run.status === 'blocked' ? r : null;
    });
    expect((await api('POST', `/api/agents/approvals/${blocked.approvals[0]!.id}`, { decision: 'approve' })).status).toBe(200);
    expect((await dev.next('run.approval.decision', (m) => m.requestId === 'r-1')).decision).toBe('allow');

    dev.send({ t: 'run.event', runId, seq: 2, event: { type: 'message', text: 'duplikat' } });
    dev.send({ t: 'run.event', runId, seq: 3, event: { type: 'message', text: 'dwa' } });
    dev.send({ t: 'run.done', runId, seq: 4, status: 'succeeded', result: 'ok', error: null });
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'succeeded' ? r : null;
    });
    expect(done.events.filter((e) => e.type === 'message').map((e) => (e.data as { text: string }).text)).toEqual(['jeden', 'dwa']);
    dev.ws.close();
  });
});
