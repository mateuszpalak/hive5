import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AgentDetails, AgentPermissionMode, AuthTokenResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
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

async function deviceAgent(permissions: AgentPermissionMode): Promise<{ device: RegisterDeviceResponse; agent: AgentDetails }> {
  const device = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: `Laptop ${crypto.randomUUID().slice(0, 4)}`, os: 'linux' })).body;
  const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: `Reader ${crypto.randomUUID().slice(0, 4)}`, runnerTarget: `device:${device.device.id}`, permissions }))
    .body.agent;
  return { device, agent };
}

async function deviceJob(dev: Device, agentId: string) {
  const agents = t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<{ runId: string; done: Promise<unknown> }> };
  const { runId, done } = await agents.runAgent(agentId, { prompt: 'Find the login handler', actingUserId: owner.user.id, context: {} });
  const start = await dev.next('run.start', (m) => m.job.runId === runId);
  dev.send({ t: 'run.accepted', runId, sandbox: 'bwrap' });
  dev.send({ t: 'run.done', runId, seq: 1, status: 'succeeded', result: 'Done', error: null, providerSessionId: `sess-${runId}` });
  await done;
  await t.bus.idle();
  return start.job;
}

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

  it('a device without allowed_tools gets the job it knows (no allowedTools)', async () => {
    const { device, agent } = await deviceAgent('read_only');
    const dev = new Device();
    await dev.connect(device.token, FEATURES);
    const job = await deviceJob(dev, agent.id);
    expect(job.permissionMode).toBe('read_only');
    expect(job.allowedTools).toBeUndefined();
    await dev.close();
  });
});
