import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AgentRunEvent, AuthTokenResponse, RegisterDeviceResponse, RunnerJob, RunnerServerMessage } from '@hive/contracts';
import type { SessionStartParams } from '@hive/hive5-core-client';
import { FakeCore, type FakeAgentScript } from '@hive/hive5-core-client/fake';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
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

const NETWORK_SDK =
  'Network: not restricted. Agents are limited to an allowlist by default (Settings → Agent network), but this run uses the built-in runtime, which cannot enforce it (Hive5 Core can). Update it, or save the setting to require the restriction.';
const NO_ACCOUNT = 'The person starting the agent has no connected Claude account; connect it in Settings → AI accounts.';
const HIVE_TOOLS = [
  'search_knowledge',
  'read_knowledge',
  'search_code',
  'read_code',
  'write_knowledge',
  'remember',
  'recall',
  'get_task',
  'create_task',
  'update_task',
  'post_message',
  'request_approval',
  'propose_instructions_change',
  'ask_choices',
  'request_decision',
  'workflow_gate_decide',
  'set_status',
  'list_open_questions',
  'get_setup_status',
  'propose_action',
];

describe('sdk backend (built-in runtime on the server)', () => {
  let t: TestApp;
  let ola: AuthTokenResponse;
  let jan: AuthTokenResponse;
  const c = client(() => t);

  beforeAll(async () => {
    t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir, HIVE_AGENT_RUNTIME: 'sdk', HIVE_LEGACY_SERVER_RUNTIME: '1' } });
    ola = await t.login('ola@example.com', 'Ola');
    jan = await t.login('jan@example.com', 'Jan');
    fakeState().connected = true;
  });

  afterAll(async () => {
    fakeState().connected = true;
    await t?.close();
  });

  it('runs a turn: events, statuses, transcript, payer and tool wiring', async () => {
    const agent = await c.agent(ola.token, { name: 'Sdk', permissions: 'ask_first' });
    const before = fakeState().sessions.length;
    const runId = await c.start(agent.id, ola.token, 'hello');
    const done = await c.finished(runId, ola.token);
    expect(shape(done.events)).toEqual(['status:running', 'thinking', 'message', 'usage', 'done:succeeded']);
    expect(thoughts(done.events)).toEqual([NETWORK_SDK]);
    expect(done.events.find((e) => e.type === 'message')?.data).toEqual({ type: 'message', text: 'Hi! hello' });
    const cwd = join(t.config.dataDir, 'workspaces', 'agents', agent.id);
    expect(done.run).toMatchObject({
      status: 'succeeded',
      result: 'Hi! hello',
      error: null,
      usage: { inputTokens: 10, outputTokens: 3 },
      runner: 'server',
      runtime: 'sdk',
      sandbox: 'none',
      network: { access: 'allowlist', restricted: false },
      cwd,
      eventCount: 5,
      payer: { userId: ola.user.id, rule: 'caller' },
    });
    const session = fakeState().sessions[before]!;
    expect(Object.keys(session).sort()).toEqual(['configDir', 'cwd', 'guards', 'model', 'permissionMode', 'requestApproval', 'sandbox', 'systemPrompt', 'toolContext', 'tools']);
    expect(session.tools.map((x) => x.name)).toEqual(HIVE_TOOLS);
    expect(session).toMatchObject({ permissionMode: 'ask_first', cwd, model: 'sonnet', configDir: join(t.config.dataDir, 'users', ola.user.id, 'claude') });
    expect(session.toolContext).toEqual({ orgId: agent.orgId, actingUserId: ola.user.id, agentId: agent.id, runId });
    expect(session.sandbox?.allowedRoots).toEqual([cwd]);
    expect(session.sandbox?.deniedPaths).toEqual(expect.arrayContaining([t.config.dataDir, join(t.config.dataDir, 'users'), t.config.pluginsDir, t.config.catalogDir, '/app', '/data']));
    expect(session.systemPrompt).toContain('Sdk');
  });

  it('fails without a connected account of the payer', async () => {
    const agent = await c.agent(ola.token, { name: 'Sdk payer' });
    fakeState().connected = false;
    try {
      const runId = await c.start(agent.id, ola.token, 'hello');
      const done = await c.finished(runId, ola.token);
      expect(shape(done.events)).toEqual(['status:running', 'thinking', 'error', 'done:failed']);
      expect(errors(done.events)).toEqual([NO_ACCOUNT]);
      expect(done.run).toMatchObject({ status: 'failed', error: NO_ACCOUNT, result: null, usage: null, runtime: 'sdk', sandbox: 'none', cwd: null, eventCount: 4 });
    } finally {
      fakeState().connected = true;
    }
  });

  it('fails a turn the provider reports as failed', async () => {
    const agent = await c.agent(ola.token, { name: 'Sdk fail' });
    const runId = await c.start(agent.id, ola.token, 'fail');
    const done = await c.finished(runId, ola.token);
    expect(shape(done.events)).toEqual(['status:running', 'thinking', 'error', 'done:failed']);
    expect(errors(done.events)).toEqual(['Something went wrong']);
    expect(done.run).toMatchObject({ status: 'failed', error: 'Something went wrong', result: null, usage: null, runtime: 'sdk', eventCount: 4 });
  });

  it('asks for tool approvals through the run requester', async () => {
    const agent = await c.agent(ola.token, { name: 'Sdk ask', permissions: 'ask_first' });
    const runId = await c.start(agent.id, ola.token, 'approve');
    const blocked = await waitUntil(async () => {
      const r = await c.runOf(runId, ola.token);
      return r.run.status === 'blocked' && r.approvals.length && shape(r.events).at(-1) === 'status:blocked' ? r : null;
    });
    expect(shape(blocked.events)).toEqual(['status:running', 'thinking', 'approval_request', 'status:blocked']);
    expect(blocked.approvals).toEqual([
      expect.objectContaining({ kind: 'tool', tool: 'Bash', title: 'Run command: ls', input: { command: 'ls' }, actingUserId: ola.user.id, externalId: null, status: 'pending' }),
    ]);
    expect((await c.api('POST', `/api/agents/approvals/${blocked.approvals[0]!.id}`, ola.token, { decision: 'approve' })).status).toBe(200);
    const done = await c.finished(runId, ola.token);
    expect(shape(done.events)).toEqual(['status:running', 'thinking', 'approval_request', 'status:blocked', 'status:running', 'message', 'done:succeeded']);
    expect(done.run).toMatchObject({ status: 'succeeded', result: 'approved', usage: null, eventCount: 7 });
  });

  it('pays with the caller, not the agent owner (D9)', async () => {
    const agent = await c.agent(ola.token, { name: 'Sdk shared' });
    const before = fakeState().sessions.length;
    const runId = await c.start(agent.id, jan.token, 'hello');
    const done = await c.finished(runId, jan.token);
    expect(shape(done.events)).toEqual(['status:running', 'thinking', 'message', 'usage', 'done:succeeded']);
    expect(done.run).toMatchObject({ actingUserId: jan.user.id, status: 'succeeded', payer: { userId: jan.user.id, rule: 'caller' } });
    expect(fakeState().sessions[before]?.configDir).toBe(join(t.config.dataDir, 'users', jan.user.id, 'claude'));
  });
});

describe('core backend (Hive5 Core on the server, FakeCore)', () => {
  let t: TestApp;
  let ola: AuthTokenResponse;
  let jan: AuthTokenResponse;
  let base: string;
  let core: FakeCore;
  let script: FakeAgentScript;
  const c = client(() => t);
  const startParams = () => core.calls.filter((x) => x.method === 'session.start').map((x) => x.params as SessionStartParams & { kind: 'agent' });
  const sessionOf = (runId: string) => core.sessions().find((s) => s.labels['hive.runId'] === runId);

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'hrb-'));
    core = new FakeCore({ agentScript: (x) => script(x) });
    await core.listen(join(base, 'core.sock'));
    t = await createTestApp({
      modules: ['agents'],
      env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir, HIVE_AGENT_RUNTIME: 'core', HIVE_LEGACY_SERVER_RUNTIME: '1', HIVE5_CORE_SOCKET: join(base, 'core.sock') },
    });
    ola = await t.login('ola@example.com', 'Ola');
    jan = await t.login('jan@example.com', 'Jan');
    fakeState().connected = true;
  });

  afterAll(async () => {
    fakeState().connected = true;
    await t?.close();
    await core?.close();
    await rm(base, { recursive: true, force: true });
  });

  it('runs a turn: events, statuses, transcript, payer and session wiring', async () => {
    script = async (x) => {
      x.emit({ type: 'thinking', text: 'Analysis' });
      x.text('Done!');
      x.emit({ type: 'usage', usage: { inputTokens: 5, outputTokens: 2 } });
      return { result: 'Done!', usage: { inputTokens: 5, outputTokens: 2 } };
    };
    const agent = await c.agent(ola.token, { name: 'Core', permissions: 'ask_first' });
    const runId = await c.start(agent.id, ola.token, 'Do it');
    const done = await c.finished(runId, ola.token);
    expect(shape(done.events)).toEqual(['status:running', 'thinking', 'thinking', 'message', 'usage', 'done:succeeded']);
    expect(thoughts(done.events)).toEqual(['Network: only the allowlist (the default list; Settings → Agent network). Other connections are blocked.', 'Analysis']);
    const cwd = join(t.config.dataDir, 'workspaces', 'agents', agent.id, 'users', ola.user.id);
    expect(done.run).toMatchObject({
      status: 'succeeded',
      result: 'Done!',
      error: null,
      usage: { inputTokens: 5, outputTokens: 2 },
      runner: 'server',
      runtime: 'core',
      sandbox: 'none',
      network: { access: 'allowlist', restricted: true },
      cwd,
      eventCount: 6,
      payer: { userId: ola.user.id, rule: 'caller' },
    });
    const params = startParams().find((p) => p.idempotencyKey === runId)!;
    expect(Object.keys(params).sort()).toEqual(['agent', 'cwd', 'env', 'idempotencyKey', 'isolation', 'kind', 'labels', 'name']);
    expect(Object.keys(params.agent).sort()).toEqual([
      'allowedTools',
      'claudeConfigDir',
      'guards',
      'idleTimeoutSec',
      'maxTurns',
      'mcpServers',
      'model',
      'permissionMode',
      'prompt',
      'settingSources',
      'systemPrompt',
      'systemPromptMode',
    ]);
    expect(params).toMatchObject({
      kind: 'agent',
      name: 'Core',
      cwd,
      env: {},
      labels: { 'hive.runId': runId, 'hive.agentId': agent.id, 'hive.orgId': agent.orgId, 'hive.userId': ola.user.id, 'hive.source': 'server' },
      isolation: { runAsKey: `user:${ola.user.id}`, sandbox: 'auto', network: { mode: 'proxy', allow: [], includeDefaults: true, mcpOrigins: [`http://127.0.0.1:${t.config.port}`] } },
    });
    expect(params.agent).toMatchObject({
      prompt: 'Do it',
      systemPromptMode: 'append',
      model: 'sonnet',
      permissionMode: 'ask_first',
      maxTurns: 60,
      claudeConfigDir: join(t.config.dataDir, 'users', ola.user.id, 'claude'),
      idleTimeoutSec: 0,
      settingSources: [],
    });
    expect(params.agent.systemPrompt).toContain('Core');
    expect(params.agent.allowedTools).toEqual([
      'mcp__hive__search_knowledge',
      'mcp__hive__read_knowledge',
      'mcp__hive__search_code',
      'mcp__hive__read_code',
      'mcp__hive__remember',
      'mcp__hive__recall',
      'mcp__hive__get_task',
      'mcp__hive__request_approval',
      'mcp__hive__propose_instructions_change',
      'mcp__hive__ask_choices',
      'mcp__hive__request_decision',
      'mcp__hive__set_status',
      'mcp__hive__list_open_questions',
      'mcp__hive__get_setup_status',
      'mcp__hive__propose_action',
    ]);
    const hive = params.agent.mcpServers?.['hive'] as { type: string; url: string; headers: Record<string, string> };
    expect(hive).toMatchObject({ type: 'http', url: `http://127.0.0.1:${t.config.port}/mcp/run` });
    expect(hive.headers['Authorization']).toMatch(/^Bearer hive_run_/);
    await waitUntil(() => core.calls.some((x) => x.method === 'session.kill' && (x.params as { sessionId: string }).sessionId === sessionOf(runId)?.id));
  });

  it('fails before the session without a connected account of the payer', async () => {
    const agent = await c.agent(ola.token, { name: 'Core payer' });
    fakeState().connected = false;
    try {
      const runId = await c.start(agent.id, ola.token, 'hello');
      const done = await c.finished(runId, ola.token);
      expect(shape(done.events)).toEqual(['status:running', 'error', 'done:failed']);
      expect(errors(done.events)).toEqual([NO_ACCOUNT]);
      expect(done.run).toMatchObject({ status: 'failed', error: NO_ACCOUNT, result: null, usage: null, runtime: 'core', sandbox: null, network: null, cwd: null, eventCount: 3 });
      expect(startParams().some((p) => p.idempotencyKey === runId)).toBe(false);
    } finally {
      fakeState().connected = true;
    }
  });

  it('fails a turn the daemon reports as failed', async () => {
    script = async () => {
      throw new Error('boom');
    };
    const agent = await c.agent(ola.token, { name: 'Core fail' });
    const runId = await c.start(agent.id, ola.token, 'hello');
    const done = await c.finished(runId, ola.token);
    expect(shape(done.events)).toEqual(['status:running', 'thinking', 'error', 'done:failed']);
    expect(errors(done.events)).toEqual(['boom']);
    expect(done.run).toMatchObject({ status: 'failed', error: 'boom', result: null, usage: null, runtime: 'core', sandbox: 'none', eventCount: 4 });
  });

  it('relays tool approvals to the run requester and answers the daemon', async () => {
    script = async (x) => {
      const res = await x.requestApproval({ tool: 'Bash', input: { command: 'npm test' }, title: 'Run command: npm test' });
      return { result: res.decision };
    };
    const agent = await c.agent(ola.token, { name: 'Core ask', permissions: 'ask_first' });
    const runId = await c.start(agent.id, ola.token, 'Tests');
    const blocked = await waitUntil(async () => {
      const r = await c.runOf(runId, ola.token);
      return r.run.status === 'blocked' && r.approvals.length && shape(r.events).at(-1) === 'status:blocked' ? r : null;
    });
    expect(shape(blocked.events)).toEqual(['status:running', 'thinking', 'approval_request', 'status:blocked']);
    expect(blocked.approvals).toEqual([
      expect.objectContaining({
        kind: 'tool',
        tool: 'Bash',
        title: 'Run command: npm test',
        input: { command: 'npm test' },
        actingUserId: ola.user.id,
        status: 'pending',
        externalId: expect.any(String),
      }),
    ]);
    expect((await c.api('POST', `/api/agents/approvals/${blocked.approvals[0]!.id}`, ola.token, { decision: 'approve' })).status).toBe(200);
    const done = await c.finished(runId, ola.token);
    const approve = core.calls.find((x) => x.method === 'session.approve' && (x.params as { sessionId: string }).sessionId === sessionOf(runId)?.id);
    expect(shape(done.events)).toEqual(['status:running', 'thinking', 'approval_request', 'status:blocked', 'status:running', 'done:succeeded']);
    expect(done.run).toMatchObject({ status: 'succeeded', result: 'allow', eventCount: 6 });
    expect(approve?.params).toEqual({ sessionId: sessionOf(runId)!.id, requestId: blocked.approvals[0]!.externalId, decision: 'allow', decidedBy: `user:${ola.user.id}` });
  });

  it('pays with the caller and isolates the session as the caller (D9)', async () => {
    script = async (x) => {
      x.text('ok');
      return { result: 'ok' };
    };
    const agent = await c.agent(ola.token, { name: 'Core shared' });
    const runId = await c.start(agent.id, jan.token, 'hello');
    const done = await c.finished(runId, jan.token);
    const params = startParams().find((p) => p.idempotencyKey === runId)!;
    expect(shape(done.events)).toEqual(['status:running', 'thinking', 'message', 'done:succeeded']);
    expect(done.run).toMatchObject({
      actingUserId: jan.user.id,
      status: 'succeeded',
      result: 'ok',
      payer: { userId: jan.user.id, rule: 'caller' },
      cwd: join(t.config.dataDir, 'workspaces', 'agents', agent.id, 'users', jan.user.id),
    });
    expect(params.labels).toMatchObject({ 'hive.userId': jan.user.id });
    expect(params.isolation).toMatchObject({ runAsKey: `user:${jan.user.id}` });
    expect(params.agent.claudeConfigDir).toBe(join(t.config.dataDir, 'users', jan.user.id, 'claude'));
  });
});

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
    t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir, HIVE_AGENT_RUNTIME: 'sdk', HIVE_LEGACY_SERVER_RUNTIME: '0' } });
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
