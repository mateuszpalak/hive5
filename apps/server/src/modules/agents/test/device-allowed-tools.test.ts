import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { z } from 'zod';
import type { AgentDetails, AgentPermissionMode, AuthTokenResponse, RegisterDeviceResponse, RunnerJob, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

let t: TestApp;
let base: string;
let pluginsDir: string;
let owner: AuthTokenResponse;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 8000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

class Device {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string, features: string[]): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.6.0', os: 'linux', protocol: 2, features });
    await this.next('hello');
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

const FEATURES = ['seq', 'resume', 'approvals', 'steer', 'repo_paths'];

async function deviceAgent(permissions: AgentPermissionMode, input: Record<string, unknown> = {}): Promise<{ device: RegisterDeviceResponse; agent: AgentDetails }> {
  const device = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: `Laptop ${crypto.randomUUID().slice(0, 4)}`, os: 'linux' })).body;
  const agent = (
    await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: `Reader ${crypto.randomUUID().slice(0, 4)}`, runnerTarget: `device:${device.device.id}`, permissions, ...input })
  ).body.agent;
  return { device, agent };
}

async function startJob(dev: Device, agentId: string, context: Record<string, unknown> = {}) {
  const agents = t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<{ runId: string; done: Promise<unknown> }> };
  const { runId, done } = await agents.runAgent(agentId, { prompt: 'Find the login handler', actingUserId: owner.user.id, context });
  const { job } = await dev.next('run.start', (m) => m.job.runId === runId);
  dev.send({ t: 'run.accepted', runId, sandbox: 'bwrap' });
  const finish = async (): Promise<void> => {
    dev.send({ t: 'run.done', runId, seq: 1, status: 'succeeded', result: 'Done', error: null, providerSessionId: `sess-${runId}` });
    await done;
    await t.bus.idle();
  };
  return { job, finish };
}

async function deviceJob(dev: Device, agentId: string) {
  const { job, finish } = await startJob(dev, agentId);
  await finish();
  return job;
}

async function servedTools(job: RunnerJob): Promise<string[]> {
  const res = await t.app.inject({
    method: 'POST',
    url: '/mcp/run',
    headers: { authorization: `Bearer ${job.mcp!.token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  });
  expect(res.statusCode).toBe(200);
  return res.json<{ result: { tools: { name: string }[] } }>().result.tools.map((tool) => tool.name);
}

const promptTools = (job: RunnerJob): string[] => [...job.systemPrompt.matchAll(/^- `([a-z0-9_]+)`: /gm)].map((m) => m[1]!);
const fakeTool = (name: string, readOnly?: boolean) => ({
  name,
  description: `Fake ${name}`,
  ...(readOnly === undefined ? {} : { readOnly }),
  inputSchema: z.object({}),
  handler: async () => ({ content: 'ok' }),
});

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ola@allowed-tools.test', 'Ola');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('read-only Hive tools on a device job (PLQ-667)', () => {
  it('a read-only agent on a device with allowed_tools gets the read-only Hive tools, never a write tool', async () => {
    const { device, agent } = await deviceAgent('read_only');
    const dev = new Device();
    await dev.connect(device.token, [...FEATURES, 'allowed_tools']);
    const job = await deviceJob(dev, agent.id);
    expect(job.permissionMode).toBe('read_only');
    expect(job.allowedTools).toEqual(expect.arrayContaining(['mcp__hive__search_code', 'mcp__hive__read_code', 'mcp__hive__search_knowledge', 'mcp__hive__get_task']));
    expect(job.allowedTools).not.toContain('mcp__hive__create_task');
    expect(job.allowedTools).not.toContain('mcp__hive__write_knowledge');
    expect(job.allowedTools!.every((name) => name.startsWith('mcp__hive__'))).toBe(true);
    await dev.close();
  });
});

describe('app, canvas and remote agent tools on a device job (PLQ-818)', () => {
  const READ_ONLY = ['list_remote_agents', 'canvas_get', 'demo_get_issue'];
  const WRITING = ['delegate_to_remote_agent', 'canvas_update', 'demo_create_issue', 'demo_unmarked'];
  let canvasFails = false;

  beforeAll(() => {
    t.services.provide('a2a', { agentTools: () => [fakeTool('list_remote_agents', true), fakeTool('delegate_to_remote_agent')] } as never);
    t.services.provide('canvas', {
      agentTools: () => {
        if (canvasFails) throw new Error('canvas broke');
        return [fakeTool('canvas_get', true), fakeTool('canvas_update', false)];
      },
    } as never);
    t.services.provide('marketplace', {
      list: async () => [],
      getInstalled: async () => [],
      getInstalledItem: async ({ slug }: { slug: string }) => {
        if (slug === 'broken') throw new Error('settings cannot be read');
        return slug === 'demo' ? { installation: { enabled: true } } : null;
      },
      getAppTools: async () => [fakeTool('get_issue', true), fakeTool('create_issue', false), fakeTool('unmarked')],
    } as never);
  });

  async function connected(permissions: AgentPermissionMode, input: Record<string, unknown> = {}) {
    const { device, agent } = await deviceAgent(permissions, input);
    const dev = new Device();
    await dev.connect(device.token, [...FEATURES, 'allowed_tools']);
    return { dev, agent };
  }

  it.each(['read_only', 'ask_first'] as const)('%s: the prompt names every tool the run endpoint serves, allowedTools only the read-only ones', async (permissions) => {
    const { dev, agent } = await connected(permissions, { apps: ['demo'] });
    const { job, finish } = await startJob(dev, agent.id);
    expect(job.permissionMode).toBe(permissions);
    expect(promptTools(job)).toEqual(expect.arrayContaining([...READ_ONLY, ...WRITING]));
    expect(promptTools(job)).toEqual(await servedTools(job));
    expect(job.allowedTools).toEqual(expect.arrayContaining(READ_ONLY.map((name) => `mcp__hive__${name}`)));
    for (const name of WRITING) expect(job.allowedTools).not.toContain(`mcp__hive__${name}`);
    await finish();
    await dev.close();
  });

  it.each([
    ['read_only', true],
    ['ask_first', false],
  ] as const)('%s: a direct call of a write tool with the run token is refused: %s', async (permissions, refused) => {
    const { dev, agent } = await connected(permissions, { apps: ['demo'] });
    const { job, finish } = await startJob(dev, agent.id);
    const callTool = async (name: string) => {
      const res = await t.app.inject({
        method: 'POST',
        url: '/mcp/run',
        headers: { authorization: `Bearer ${job.mcp!.token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } },
      });
      return res.json<{ result: { isError?: boolean } }>().result.isError === true;
    };
    expect(await callTool('demo_create_issue')).toBe(refused);
    expect(await callTool('demo_get_issue')).toBe(false);
    await finish();
    await dev.close();
  });

  it('a planning run gets submit_plan once and may call it, never a write tool', async () => {
    const { dev, agent } = await connected('full', { apps: ['demo'] });
    const { job, finish } = await startJob(dev, agent.id, { planFirst: true });
    expect(job.permissionMode).toBe('read_only');
    expect(promptTools(job).filter((name) => name === 'submit_plan')).toHaveLength(1);
    expect(job.allowedTools).toContain('mcp__hive__submit_plan');
    for (const name of WRITING) expect(job.allowedTools).not.toContain(`mcp__hive__${name}`);
    await finish();
    await dev.close();
  });

  it('apps and a canvas that fail to load do not block the run; the run says which app is unavailable', async () => {
    canvasFails = true;
    try {
      const { dev, agent } = await connected('read_only', { apps: ['broken', 'missing', 'demo'] });
      const { job, finish } = await startJob(dev, agent.id);
      await finish();
      expect(job.allowedTools).toEqual(expect.arrayContaining(['mcp__hive__search_code', 'mcp__hive__demo_get_issue']));
      expect(promptTools(job)).not.toContain('canvas_get');
      const { body } = await api<{ run: { status: string }; events: { data: { type: string; text?: string } }[] }>('GET', `/api/agents/runs/${job.runId}`, owner.token);
      expect(body.run.status).toBe('succeeded');
      const notes = body.events.flatMap((e) => (e.data.type === 'thinking' ? [e.data.text] : []));
      expect(notes).toContain('App broken unavailable: settings cannot be read');
      expect(notes).toContain('App missing unavailable: the app is not installed or is turned off');
      await dev.close();
    } finally {
      canvasFails = false;
    }
  });
});
