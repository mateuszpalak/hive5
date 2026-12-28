import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API_CONTRACT_REVISION,
  type AgentApproval,
  type AgentDetails,
  type AgentRunDetails,
  type AuthTokenResponse,
  type Device,
  type PairingPollResponse,
  type PairingStartResponse,
  type PersistedRunEvent,
  type RegisterDeviceResponse,
  type RunnerServerMessage,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { generateUserCode, tokenBox } from '../pairing.ts';
import { rejectionMessage } from '../rejections.ts';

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

const runOf = async (runId: string) => (await api<{ run: AgentRunDetails; events: PersistedRunEvent[]; approvals: AgentApproval[] }>('GET', `/api/agents/runs/${runId}`, owner.token)).body;

class V2Device {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  closeCode: number | null = null;
  async connect(token: string, activeRuns: { runId: string; lastSeq: number; finished?: boolean }[] = []): Promise<void> {
    this.messages.length = 0;
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    this.ws.on('close', (code) => (this.closeCode = code));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.2.0', os: 'linux', protocol: 2, features: ['seq', 'resume', 'approvals', 'steer'], activeRuns: activeRuns.map((r) => ({ finished: false, ...r })) });
    this.send({ t: 'ping' });
    await this.next('pong');
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  async next<T extends RunnerServerMessage['t']>(type: T, pred: (m: Extract<RunnerServerMessage, { t: T }>) => boolean = () => true): Promise<Extract<RunnerServerMessage, { t: T }>> {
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

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-runners2-catalog-'));
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir, HIVE_RUNNER_RESUME_GRACE_MS: '600' } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ewa@example.com', 'Ewa');
  other = await t.login('adam@example.com', 'Adam');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

async function deviceAgent(permissions = 'ask_first'): Promise<{ device: RegisterDeviceResponse; agent: AgentDetails }> {
  const device = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: `Dev ${Math.random().toString(36).slice(2, 6)}`, os: 'linux' })).body;
  const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Zdalny', runnerTarget: `device:${device.device.id}`, permissions })).body.agent;
  return { device, agent };
}

describe('pairing helpers', () => {
  it('generates readable codes and seals tokens', () => {
    for (let i = 0; i < 50; i++) expect(generateUserCode()).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const box = tokenBox('secret');
    const sealed = box.seal('hive_dev_abc');
    expect(sealed).not.toContain('hive_dev_abc');
    expect(box.open(sealed)).toBe('hive_dev_abc');
    expect(() => tokenBox('other').open(sealed)).toThrow();
    expect(rejectionMessage('no_project_mapping', '')).toMatch(/no local path/);
  });

  it('opens a pairing token and a Tailscale credential stored by the pre-PLQ-649 code', () => {
    const secret = 'stored-ciphertext-fixture-secret-0123456789';
    expect(tokenBox(secret).open('muAI5Pdx_GPyrvrk.GxP_b53_KZHj6yRGX8rB-Q.1W3igeSwcCvvxMJLGv5K2diOnkykVa5sKA')).toBe('hive_runner_pairing_token');
    const tailscale = 'IIhZDL5hnz_90uxI.LEWhTvZpHsiqXxbKb98oBA.xwg0hGfrtlJC9EvzoYIjVDTkhygrD4dg70gsQvbejP5vUHrmFuXOUzH3qTYfW3nmYGF0KFYXVg';
    expect(tokenBox(secret, 'hive-runner-tailscale').open(tailscale)).toBe('{"kind":"oauth","clientId":"cid","clientSecret":"csec"}');
  });
});

describe('device pairing (device-code flow)', () => {
  it('pairs a runner after the user confirms the code, hands the token out once', async () => {
    const start = await api<PairingStartResponse>('POST', '/api/runners/pairings', null, { name: 'Serwer CI', os: 'linux', runnerVersion: '0.2.0' });
    expect(start.status).toBe(201);
    const { pairingId, userCode, pollToken, verificationUrl } = start.body;
    expect(verificationUrl).toContain(`/settings?tab=devices&pair=${userCode}`);
    const poll = () => api<PairingPollResponse>('POST', `/api/runners/pairings/${pairingId}/poll`, null, { pollToken });
    expect((await poll()).body.status).toBe('pending');
    expect((await api('POST', `/api/runners/pairings/${pairingId}/poll`, null, { pollToken: 'x'.repeat(40) })).status).toBe(404);

    expect((await api('GET', `/api/runners/pairings/${userCode}`, null)).status).toBe(401);
    const info = await api<{ pairing: { name: string; status: string; requesterIp: string | null; createdAt: string } }>('GET', `/api/runners/pairings/${userCode.toLowerCase()}`, owner.token);
    expect(info.body.pairing).toMatchObject({ name: 'Serwer CI', status: 'pending' });
    expect(info.body.pairing.requesterIp).toBeTruthy();
    expect(info.body.pairing.createdAt).toBeTruthy();

    const approved = await api<{ device: Device }>('POST', '/api/runners/pairings/approve', owner.token, { userCode, name: 'My CI server' });
    expect(approved.status).toBe(200);
    expect(approved.body.device).toMatchObject({ name: 'My CI server', ownerId: owner.user.id, runnerVersion: '0.2.0', myDevice: false });
    const runners = t.services.get('runners');
    const orgId = approved.body.device.orgId;
    const before = await runners.resolveDevice(owner.user.id, orgId, 'my-device');
    expect(before?.deviceId).not.toBe(approved.body.device.id);
    expect((await api('PATCH', `/api/runners/devices/${approved.body.device.id}`, other.token, { myDevice: true })).status).not.toBe(200);
    expect((await api<{ device: Device }>('PATCH', `/api/runners/devices/${approved.body.device.id}`, owner.token, { myDevice: true })).body.device.myDevice).toBe(true);
    expect((await api('POST', '/api/runners/pairings/approve', other.token, { userCode })).status).toBe(400);

    const got = (await poll()).body;
    expect(got.status).toBe('approved');
    const token = (got as Extract<PairingPollResponse, { status: 'approved' }>).token;
    expect(token).toMatch(/^hive_dev_/);
    expect((await poll()).body.status).toBe('expired');

    const dev = new V2Device();
    await dev.connect(token);
    const hello = await dev.next('hello');
    expect(hello).toMatchObject({ deviceId: approved.body.device.id, protocol: 2, contractRevision: API_CONTRACT_REVISION });
    expect(hello.features).toEqual(expect.arrayContaining(['seq', 'resume', 'approvals']));
    await dev.close();
  });

  it('can be denied', async () => {
    const start = (await api<PairingStartResponse>('POST', '/api/runners/pairings', null, { name: 'Obcy', os: 'linux' })).body;
    expect((await api('POST', '/api/runners/pairings/deny', owner.token, { userCode: start.userCode })).status).toBe(200);
    expect((await api<PairingPollResponse>('POST', `/api/runners/pairings/${start.pairingId}/poll`, null, { pollToken: start.pollToken })).body.status).toBe('denied');
    expect((await api('POST', '/api/runners/pairings/approve', owner.token, { userCode: start.userCode })).status).toBe(400);
    expect((await api('POST', '/api/runners/pairings/approve', owner.token, { userCode: 'nope' })).status).toBe(400);
  });
});

describe('/ws/runner protocol v2', () => {
  it('streams events with seq/ack, relays approvals to the requester and finishes', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new V2Device();
    await dev.connect(device.token);
    await dev.next('hello');
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Lokalnie' })).body.run.id;
    const start = await dev.next('run.start');
    expect(start.job).toMatchObject({ runId, idempotencyKey: runId, workspace: 'none', systemPromptMode: 'append' });
    expect(start.job.mcp?.url).toBe('http://localhost:3560/mcp/run');
    expect(start.job.mcp?.token).toMatch(/^hive_run_/);
    dev.send({ t: 'run.accepted', runId });

    const mcp = await t.app.inject({
      method: 'POST',
      url: '/mcp/run',
      headers: { authorization: `Bearer ${start.job.mcp!.token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    expect(mcp.statusCode).toBe(200);
    expect(mcp.body).toContain('create_task');

    dev.send({ t: 'run.event', runId, seq: 1, event: { type: 'thinking', text: 'Planning' } });
    dev.send({ t: 'run.event', runId, seq: 2, event: { type: 'message', text: 'Krok 1' } });
    dev.send({ t: 'run.event', runId, seq: 2, event: { type: 'message', text: 'duplikat' } });
    await dev.next('run.ack', (m) => m.runId === runId && m.seq === 2);

    dev.send({ t: 'run.approval.request', runId, seq: 3, requestId: 'req-1', tool: 'Bash', input: { command: 'rm -rf build' }, title: 'Run command: rm -rf build' });
    const blocked = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'blocked' && r.approvals.length ? r : null;
    });
    expect(blocked.approvals[0]).toMatchObject({ kind: 'tool', tool: 'Bash', title: 'Run command: rm -rf build' });
    expect((await api('POST', `/api/agents/approvals/${blocked.approvals[0]!.id}`, other.token, { decision: 'approve' })).status).toBe(403);
    expect((await api('POST', `/api/agents/approvals/${blocked.approvals[0]!.id}`, owner.token, { decision: 'reject', comment: 'do not delete' })).status).toBe(200);
    const decision = await dev.next('run.approval.decision', (m) => m.requestId === 'req-1');
    expect(decision).toMatchObject({ runId, decision: 'deny' });
    expect(decision.message).toContain('do not delete');
    await waitFor(async () => (await runOf(runId)).run.status === 'running');

    dev.send({ t: 'run.done', runId, seq: 4, status: 'succeeded', result: 'Zrobione', error: null, providerSessionId: 'cs-1', usage: { inputTokens: 3, outputTokens: 4 } });
    await dev.next('run.ack', (m) => m.runId === runId && m.seq === 4);
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'succeeded' ? r : null;
    });
    expect(done.run.result).toBe('Zrobione');
    expect(done.run.usage).toMatchObject({ inputTokens: 3, outputTokens: 4 });
    const texts = done.events.filter((e) => e.type === 'message').map((e) => (e.data as { text: string }).text);
    expect(texts).toEqual(['Krok 1']);
    await dev.close();
  });

  it('drops malformed run events from a runner and keeps the valid ones (PLQ-515)', async () => {
    const { device, agent } = await deviceAgent('full');
    const dev = new V2Device();
    await dev.connect(device.token);
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Malformed' })).body.run.id;
    await dev.next('run.start');
    dev.send({ t: 'run.event', runId, seq: 1, event: { type: 'message' } });
    dev.send({ t: 'run.event', runId, seq: 2, event: { type: 'tool_result', id: 't1', output: 'ok', isError: 'no' } });
    dev.send({ t: 'run.event', runId, seq: 3, event: { type: 'shell_exec', command: 'id' } });
    dev.send({ t: 'run.event', runId, seq: 4, event: { type: 'message', text: 'x'.repeat(1_000_001) } });
    dev.send({ t: 'run.event', runId, seq: 5, event: { type: 'message', text: 'valid', extra: 'stripped' } });
    await dev.next('run.ack', (m) => m.runId === runId && m.seq === 5);
    dev.send({ t: 'run.done', runId, seq: 6, status: 'succeeded', result: 'ok', error: null });
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'succeeded' ? r : null;
    });
    expect(done.events.filter((e) => e.type === 'message').map((e) => e.data)).toEqual([{ type: 'message', text: 'valid' }]);
    expect(done.events.some((e) => e.type === 'tool_result')).toBe(false);
    await dev.close();
  });

  it('survives a short disconnect: resume with queued steer, then finish', async () => {
    const { device, agent } = await deviceAgent('full');
    const dev = new V2Device();
    await dev.connect(device.token);
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Disconnect' })).body.run.id;
    await dev.next('run.start');
    dev.send({ t: 'run.event', runId, seq: 1, event: { type: 'message', text: 'before' } });
    await waitFor(async () => (await runOf(runId)).events.some((e) => e.type === 'message'));
    await dev.close();

    await new Promise((r) => setTimeout(r, 100));
    expect((await runOf(runId)).run.status).toBe('running');
    expect((await api('POST', `/api/agents/runs/${runId}/steer`, owner.token, { text: 'add tests' })).status).toBe(200);

    await dev.connect(device.token, [{ runId, lastSeq: 2 }]);
    const resume = await dev.next('run.resume', (m) => m.runId === runId);
    expect(resume).toMatchObject({ action: 'resume', lastSeq: 1 });
    expect((await dev.next('run.steer', (m) => m.runId === runId)).text).toBe('add tests');
    dev.send({ t: 'run.event', runId, seq: 2, event: { type: 'message', text: 'after' } });
    dev.send({ t: 'run.done', runId, seq: 3, status: 'succeeded', result: 'ok', error: null });
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'succeeded' ? r : null;
    });
    expect(done.events.filter((e) => e.type === 'message').map((e) => (e.data as { text: string }).text)).toEqual(['before', 'after']);
    await dev.close();
  });

  it('fails a run the device lost or did not bring back in time', async () => {
    const { device, agent } = await deviceAgent('full');
    const dev = new V2Device();
    await dev.connect(device.token);
    const lost = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'I will get lost' })).body.run.id;
    await dev.next('run.start', (m) => m.job.runId === lost);
    await dev.close();
    await dev.connect(device.token, []);
    const r1 = await waitFor(async () => {
      const r = await runOf(lost);
      return r.run.status === 'failed' ? r : null;
    });
    expect(r1.run.error).toMatch(/lost the run/);

    const late = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'I will be late' })).body.run.id;
    await dev.next('run.start', (m) => m.job.runId === late);
    await dev.close();
    const r2 = await waitFor(async () => {
      const r = await runOf(late);
      return r.run.status === 'failed' ? r : null;
    });
    expect(r2.run.error).toMatch(/did not come back online/);
  });

  it('offers runs the server does not know to the agents module through the runOrphans port (D95)', async () => {
    const { device } = await deviceAgent('full');
    const port = t.services.get('runOrphans');
    expect(await port.adopt({ deviceId: device.device.id, runId: crypto.randomUUID(), lastSeq: 0, finished: false })).toBeNull();
  });

  it('reports rejected jobs with a helpful message and abandons unknown runs', async () => {
    const { device, agent } = await deviceAgent('full');
    const dev = new V2Device();
    await dev.connect(device.token, [{ runId: crypto.randomUUID(), lastSeq: 3 }]);
    const abandon = await dev.next('run.resume');
    expect(abandon.action).toBe('abandon');
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Projekt' })).body.run.id;
    await dev.next('run.start', (m) => m.job.runId === runId);
    dev.send({ t: 'run.rejected', runId, code: 'no_project_mapping', message: 'No local path for the Hive5 project; set it in the Hive5 app (Device → Projects)' });
    const r = await waitFor(async () => {
      const x = await runOf(runId);
      return x.run.status === 'failed' ? x : null;
    });
    expect(r.run.error).toMatch(/No local path/);
    await dev.close();
  });

  it.each([
    { name: 'without a protocol', hello: {} },
    { name: 'with protocol 1', hello: { protocol: 1 } },
  ])('refuses a device $name with a readable reason and gives it no run', async ({ hello }) => {
    const { device, agent } = await deviceAgent('full');
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${device.token}` } });
    const messages: RunnerServerMessage[] = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.0.9', ...hello }));
    expect(await closed).toEqual({ code: 4426, reason: expect.stringMatching(/update the Hive5 app/) });
    expect(messages.find((m) => m.t === 'error')).toMatchObject({ code: 'protocol_outdated', message: expect.stringMatching(/update the Hive5 app/) });
    await api('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'v1' });
    expect(messages.some((m) => m.t === 'run.start')).toBe(false);
  });
});
