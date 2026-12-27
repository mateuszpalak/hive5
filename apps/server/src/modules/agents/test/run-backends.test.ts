import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AgentRunEvent, AuthTokenResponse, RegisterDeviceResponse, RunnerJob, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';

type RunView = { run: AgentRunDetails; events: PersistedRunEvent[]; approvals: (AgentApproval & { externalId: string | null })[] };

let pluginsDir: string;
let catalogDir: string;

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-run-backends-'));
});

afterAll(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

function client(t: () => TestApp) {
  const api = async <T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> => {
    const res = await t().app.inject({ method: method as 'GET', url, headers: t().bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
  };
  const runOf = async (runId: string, token: string) => (await api<RunView>('GET', `/api/agents/runs/${runId}`, token)).body;
  const finished = (runId: string, token: string) => waitUntil(async () => ((await runOf(runId, token)).run.finishedAt ? runOf(runId, token) : null));
  const agent = async (token: string, input: Record<string, unknown>) => (await api<{ agent: AgentDetails }>('POST', '/api/agents', token, input)).body.agent;
  const start = async (agentId: string, token: string, prompt: string) => {
    const res = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, token, { prompt });
    expect(res.status).toBe(201);
    return res.body.run.id;
  };
  return { api, runOf, finished, agent, start };
}

function shape(events: PersistedRunEvent[]): string[] {
  return events.map((e) => {
    const d = e.data as AgentRunEvent & { status?: string };
    return e.type === 'status' || e.type === 'done' ? `${e.type}:${d.status}` : e.type;
  });
}

const thoughts = (events: PersistedRunEvent[]) => events.flatMap((e) => (e.data.type === 'thinking' ? [e.data.text] : []));
const errors = (events: PersistedRunEvent[]) => events.flatMap((e) => (e.data.type === 'error' ? [e.data.message] : []));

class FakeDevice {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(url: string, token: string): Promise<void> {
    this.ws = new WebSocket(`${url.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.2.0', os: 'linux', protocol: 2, features: ['seq', 'resume', 'approvals', 'steer'], activeRuns: [] });
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  job(runId: string): Promise<RunnerJob> {
    return waitUntil(() => this.messages.flatMap((m) => (m.t === 'run.start' && m.job.runId === runId ? [m.job] : []))[0]);
  }
  decision(requestId: string) {
    return waitUntil(() => this.messages.find((m) => m.t === 'run.approval.decision' && m.requestId === requestId));
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

describe('device backend (run on the payer device)', () => {
  let t: TestApp;
  let ola: AuthTokenResponse;
  let url: string;
  let device: FakeDevice;
  let deviceId: string;
  const c = client(() => t);

  beforeAll(async () => {
    t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
    await t.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = t.app.server.address();
    url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    ola = await t.login('ola@example.com', 'Ola');
    const reg = (await c.api<RegisterDeviceResponse>('POST', '/api/runners/devices', ola.token, { name: 'Desk', os: 'linux' })).body;
    deviceId = reg.device.id;
    device = new FakeDevice();
    await device.connect(url, reg.token);
    await waitUntil(async () => (await c.api<{ devices: { id: string; online: boolean }[] }>('GET', '/api/runners/devices', ola.token)).body.devices.find((d) => d.id === deviceId)?.online);
  });

  afterAll(async () => {
    await device?.close();
    await t?.close();
  });

  it('runs a turn: job, events, statuses, approval relay and usage', async () => {
    const agent = await c.agent(ola.token, { name: 'Dev', permissions: 'ask_first' });
    const runId = await c.start(agent.id, ola.token, 'Fix it');
    const job = await device.job(runId);
    await waitUntil(async () => (await c.runOf(runId, ola.token)).run.status === 'running');
    device.send({ t: 'run.accepted', runId, sandbox: 'container' });
    device.send({ t: 'run.event', runId, seq: 1, event: { type: 'thinking', text: 'Planning' } });
    device.send({ t: 'run.event', runId, seq: 2, event: { type: 'message', text: 'Fixed' } });
    device.send({ t: 'run.approval.request', runId, seq: 3, requestId: 'req-1', tool: 'Bash', input: { command: 'npm test' }, title: 'Run command: npm test' });
    const blocked = await waitUntil(async () => {
      const r = await c.runOf(runId, ola.token);
      return r.run.status === 'blocked' && r.approvals.length && shape(r.events).at(-1) === 'status:blocked' ? r : null;
    });
    expect(shape(blocked.events)).toEqual(['thinking', 'status:running', 'thinking', 'message', 'approval_request', 'status:blocked']);
    expect(blocked.approvals).toEqual([
      expect.objectContaining({ kind: 'tool', tool: 'Bash', title: 'Run command: npm test', input: { command: 'npm test' }, actingUserId: ola.user.id, status: 'pending', externalId: 'req-1' }),
    ]);
    expect((await c.api('POST', `/api/agents/approvals/${blocked.approvals[0]!.id}`, ola.token, { decision: 'approve' })).status).toBe(200);
    const decision = await device.decision('req-1');
    device.send({ t: 'run.done', runId, seq: 4, status: 'succeeded', result: 'Done', error: null, providerSessionId: 'local-1', usage: { inputTokens: 3, outputTokens: 4 } });
    const done = await c.finished(runId, ola.token);
    expect(decision).toEqual({ t: 'run.approval.decision', runId, requestId: 'req-1', decision: 'allow' });
    expect(shape(done.events)).toEqual(['thinking', 'status:running', 'thinking', 'message', 'approval_request', 'status:blocked', 'status:running', 'done:succeeded']);
    expect(thoughts(done.events)).toEqual([
      'Network: not restricted. Agents are limited to an allowlist by default (Settings → Agent network), but the Hive5 app on the device is too old to enforce it and keep Hive5 tools reachable. Update it, or save the setting to require the restriction.',
      'Planning',
    ]);
    expect(done.run).toMatchObject({
      status: 'succeeded',
      result: 'Done',
      error: null,
      usage: { inputTokens: 3, outputTokens: 4 },
      runner: `device:${deviceId}`,
      runtime: 'device',
      network: { access: 'allowlist', restricted: false },
      cwd: null,
      eventCount: 8,
      payer: { userId: ola.user.id, rule: 'caller' },
    });
    expect(Object.keys(job).sort()).toEqual([
      'actingUserId',
      'agentId',
      'allowedTools',
      'attachments',
      'guards',
      'idempotencyKey',
      'maxTurns',
      'mcp',
      'model',
      'network',
      'orgId',
      'permissionMode',
      'project',
      'projectId',
      'prompt',
      'provider',
      'resumeSessionId',
      'resumeWindowMs',
      'runId',
      'sandbox',
      'systemPrompt',
      'systemPromptMode',
      'taskId',
      'workspace',
    ]);
    expect(job).toMatchObject({
      runId,
      agentId: agent.id,
      orgId: agent.orgId,
      actingUserId: ola.user.id,
      prompt: 'Fix it',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'ask_first',
      projectId: null,
      taskId: null,
      resumeSessionId: null,
      project: null,
      workspace: 'none',
      attachments: [],
      maxTurns: 60,
      systemPromptMode: 'append',
      idempotencyKey: runId,
      network: null,
      mcp: { url: `${t.config.baseUrl}/mcp/run`, token: expect.stringMatching(/^hive_run_/) },
    });
    expect(job.systemPrompt).toContain('Dev');
  });

  it('finishes a run the device reports as failed', async () => {
    const agent = await c.agent(ola.token, { name: 'Dev fail' });
    const runId = await c.start(agent.id, ola.token, 'Break');
    await device.job(runId);
    device.send({ t: 'run.done', runId, seq: 1, status: 'failed', result: null, error: 'Device broke' });
    const done = await c.finished(runId, ola.token);
    expect(shape(done.events)).toEqual(['thinking', 'status:running', 'done:failed']);
    expect(errors(done.events)).toEqual([]);
    expect(done.run).toMatchObject({ status: 'failed', error: 'Device broke', result: null, usage: null, runtime: 'device', eventCount: 3 });
  });

  it('waits for an offline device and can be cancelled while waiting', async () => {
    await device.close();
    await waitUntil(async () => !(await c.api<{ devices: { id: string; online: boolean }[] }>('GET', '/api/runners/devices', ola.token)).body.devices.find((d) => d.id === deviceId)?.online);
    const agent = await c.agent(ola.token, { name: 'Dev wait' });
    const runId = await c.start(agent.id, ola.token, 'Later');
    const waiting = await waitUntil(async () => {
      const r = await c.runOf(runId, ola.token);
      return r.run.status === 'waiting_for_runner' && shape(r.events).at(-1) === 'thinking' ? r : null;
    });
    expect(shape(waiting.events)).toEqual(['status:waiting_for_runner', 'thinking']);
    expect(thoughts(waiting.events)).toEqual(['The device is offline; the run starts when it is back online. It waits up to 30 minutes; meanwhile you can hand it off ("Hand off…").']);
    expect(waiting.run).toMatchObject({ runtime: 'device', runner: `device:${deviceId}`, network: null, runnerWaitUntil: expect.any(String) });
    expect((await c.api('POST', `/api/agents/runs/${runId}/cancel`, ola.token)).status).toBe(200);
    const done = await c.finished(runId, ola.token);
    expect(shape(done.events)).toEqual(['status:waiting_for_runner', 'thinking', 'done:cancelled']);
    expect(done.run).toMatchObject({ status: 'cancelled', error: 'Cancelled by Ola', eventCount: 3 });
  });
});
