import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, Id, QuickJudgeInput, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-571 (D60 f2, HIVE5-CORE §10.7): `agents.quickJudge` runs as a judge job on an online device
 * the payer owns (a fake runner that answers `judge.start` like hive5-core), never in the server
 * process unless the transitional server mode is on, never on someone else's (shared) device.
 */

type JudgeStart = Extract<RunnerServerMessage, { t: 'judge.start' }>;

class FakeDevice {
  readonly jobs: JudgeStart[] = [];
  /** how the device answers a job (null = never) */
  answer: ((job: JudgeStart) => Record<string, unknown> | null) | null = (job) => ({ text: `judged: ${job.prompt}`, model: job.model ?? null });
  ws!: WebSocket;
  readonly base: string;
  constructor(base: string) {
    this.base = base;
  }
  async connect(token: string, features: string[]): Promise<void> {
    this.ws = new WebSocket(`${this.base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString()) as RunnerServerMessage;
      if (m.t !== 'judge.start') return;
      this.jobs.push(m);
      const a = this.answer?.(m);
      if (a) this.ws.send(JSON.stringify({ t: 'judge.result', requestId: m.requestId, ...a }));
    });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.2.0', os: 'Linux', protocol: 2, features, activeRuns: [] }));
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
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

const JUDGE_DEVICE = ['seq', 'resume', 'approvals', 'judge'];

async function startApp(env: Record<string, string>): Promise<{ t: TestApp; base: string }> {
  const t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_AGENT_RUNTIME: 'sdk', ...env } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  return { t, base: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}` };
}

async function pair(t: TestApp, token: string, name: string): Promise<RegisterDeviceResponse> {
  const res = await t.app.inject({ method: 'POST', url: '/api/runners/devices', headers: t.bearer(token), payload: { name, os: 'Linux' } });
  expect(res.statusCode).toBe(201);
  return res.json<RegisterDeviceResponse>();
}

let pluginsDir: string;

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
});

afterAll(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('quickJudge on the payer device (default: no server model calls)', () => {
  let t: TestApp;
  let base: string;
  let ala: AuthTokenResponse;
  let bob: AuthTokenResponse;
  let orgId: Id;
  const devices: FakeDevice[] = [];

  beforeAll(async () => {
    ({ t, base } = await startApp({ HIVE_PLUGINS_DIR: pluginsDir, HIVE_LEGACY_SERVER_RUNTIME: '0' }));
    ala = await t.login('ala@judge-device.test', 'Ala');
    bob = await t.login('bob@judge-device.test', 'Bob');
    orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  });

  afterAll(async () => {
    for (const d of devices) await d.close();
    await t?.close();
  });

  const judge = (over: Partial<QuickJudgeInput> = {}) => t.services.optional('agents')!.quickJudge!({ orgId, payerUserId: ala.user.id, system: 'Router', prompt: '{"x":1}', ...over });
  const device = async (owner: AuthTokenResponse, name: string, features = JUDGE_DEVICE): Promise<{ fake: FakeDevice; id: Id }> => {
    const paired = await pair(t, owner.token, name);
    const fake = new FakeDevice(base);
    devices.push(fake);
    await fake.connect(paired.token, features);
    await waitFor(() => t.services.optional('runners')!.supportsFeature(paired.device.id, 'seq'));
    return { fake, id: paired.device.id };
  };

  it('without an online device nothing runs: no_device, and the server never calls a model', async () => {
    const state = fakeState();
    state.connected = true;
    const before = state.sessions.length;
    expect(await judge()).toEqual({ ok: false, reason: 'no_device' });
    expect(state.sessions.length).toBe(before);
  });

  it('a device shared with the payer is never used (only the payer own devices)', async () => {
    const shared = await device(bob, 'Bob laptop');
    // PLQ-573 refuses new shares; a share row from before D60 still grants nothing
    await t.db`INSERT INTO runner_device_shares (device_id, user_id, created_by) VALUES (${shared.id}, ${ala.user.id}, ${bob.user.id})`;
    expect(await judge()).toEqual({ ok: false, reason: 'no_device' });
    expect(shared.fake.jobs).toHaveLength(0);
    await shared.fake.close();
  });

  it('an own device with an older hive5-core: device_outdated', async () => {
    const old = await device(ala, 'Old laptop', ['seq', 'resume', 'approvals']);
    expect(await judge()).toMatchObject({ ok: false, reason: 'device_outdated' });
    await old.fake.close();
    await waitFor(() => !t.services.optional('runners')!.protocolOf(old.id));
  });

  it('runs one bounded judge job on the payer own device (cheapest model, timeout)', async () => {
    const own = await device(ala, 'Ala laptop');
    const res = await judge({ provider: 'codex' });
    expect(res).toEqual({ ok: true, text: 'judged: {"x":1}', model: 'haiku' });
    expect(own.fake.jobs).toHaveLength(1);
    const job = own.fake.jobs[0]!;
    // the device runs Claude Code only; the fake plugin lists no Haiku, so the CLI alias is used
    expect(job).toMatchObject({ t: 'judge.start', provider: 'claude', model: 'haiku', system: 'Router', prompt: '{"x":1}', timeoutMs: 45_000 });
    // a workflow draft asks for the provider's default model and a longer timeout (capped at 5 min)
    await judge({ model: 'default', timeoutMs: 10 * 60_000 });
    expect(own.fake.jobs[1]).not.toHaveProperty('model');
    expect(own.fake.jobs[1]!.timeoutMs).toBe(300_000);
  });

  it('maps the device answers: limit, login, timeout, busy, failure', async () => {
    const own = devices.find((d) => d.ws.readyState === WebSocket.OPEN)!;
    own.answer = () => ({ code: 'failed', error: 'Claude AI usage limit reached|1767225600' });
    expect(await judge()).toEqual({ ok: false, reason: 'limit' });
    own.answer = () => ({ code: 'failed', error: 'Not logged in · Please run /login' });
    expect(await judge()).toEqual({ ok: false, reason: 'no_account' });
    own.answer = () => ({ code: 'timeout', error: 'The judge did not answer within 45 s' });
    expect(await judge()).toEqual({ ok: false, reason: 'error', error: 'Judging timed out' });
    own.answer = () => ({ code: 'busy', error: 'Too many judge jobs at once on this device' });
    expect(await judge()).toMatchObject({ ok: false, reason: 'unavailable' });
    own.answer = () => ({ code: 'something-new', error: 'boom' });
    expect(await judge()).toEqual({ ok: false, reason: 'error', error: 'boom' });
    // an exhausted limit stops the call before anything is sent
    const sent = own.jobs.length;
    await t.services.optional('providers')!.recordLimits(ala.user.id, 'claude', {
      provider: 'claude',
      windows: [{ id: 'five_hour', label: '5 hours', usedPercent: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
      fetchedAt: new Date().toISOString(),
      stale: false,
    });
    expect(await judge()).toEqual({ ok: false, reason: 'limit' });
    expect(own.jobs.length).toBe(sent);
    await t.services.optional('providers')!.recordLimits(ala.user.id, 'claude', {
      provider: 'claude',
      windows: [{ id: 'five_hour', label: '5 hours', usedPercent: 10, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
      fetchedAt: new Date().toISOString(),
      stale: false,
    });
  });

  it('a device that goes away mid-job, or a cancelled caller, ends the wait at once', async () => {
    const own = devices.find((d) => d.ws.readyState === WebSocket.OPEN)!;
    own.answer = null;
    const pending = judge({ timeoutMs: 60_000 });
    await waitFor(() => own.jobs.length > 0 && own.jobs.at(-1)!.timeoutMs === 60_000);
    await own.close();
    expect(await pending).toEqual({ ok: false, reason: 'no_device' });

    const again = await device(ala, 'Ala laptop 2');
    again.fake.answer = null;
    const abort = new AbortController();
    const cancelled = judge({ signal: abort.signal });
    await waitFor(() => again.fake.jobs.length > 0);
    abort.abort();
    expect(await cancelled).toMatchObject({ ok: false, reason: 'error' });
  });

  it('too long a prompt is refused before anything is sent', async () => {
    expect(await judge({ prompt: 'x'.repeat(200_001) })).toEqual({ ok: false, reason: 'error', error: 'The judging prompt is too long' });
  });
});

describe('quickJudge in the transitional server mode (HIVE_LEGACY_SERVER_RUNTIME=1, D60 h2)', () => {
  let t: TestApp;
  let base: string;
  let ala: AuthTokenResponse;
  let orgId: Id;
  let fake: FakeDevice | null = null;

  beforeAll(async () => {
    ({ t, base } = await startApp({ HIVE_PLUGINS_DIR: pluginsDir, HIVE_LEGACY_SERVER_RUNTIME: '1' }));
    ala = await t.login('ala@judge-legacy.test', 'Ala');
    orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  });

  afterAll(async () => {
    await fake?.close();
    await t?.close();
  });

  it('the payer device first; the server login only when no device of theirs is online', async () => {
    const state = fakeState();
    state.connected = true;
    const before = state.sessions.length;
    const judge = () => t.services.optional('agents')!.quickJudge!({ orgId, payerUserId: ala.user.id, system: 'Router', prompt: 'p' });
    expect(await judge()).toEqual({ ok: true, text: 'Hi! p', model: null });
    expect(state.sessions.length).toBe(before + 1);

    const paired = await pair(t, ala.token, 'Ala laptop');
    fake = new FakeDevice(base);
    await fake.connect(paired.token, JUDGE_DEVICE);
    await waitFor(() => t.services.optional('runners')!.supportsFeature(paired.device.id, 'judge'));
    expect(await judge()).toEqual({ ok: true, text: 'judged: p', model: 'haiku' });
    expect(state.sessions.length).toBe(before + 1);
  });
});
