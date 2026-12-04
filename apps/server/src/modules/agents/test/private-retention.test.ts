import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AgentDetails, AuthTokenResponse, Channel, ChatService, RegisterDeviceResponse, ReleaseRunResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-595 (D11, D67 c1): a device job from a DM / group DM carries `privateConversation`, so the
 * device runs it in the conversation's own scratch folder and removes its content when the resume
 * window ends or on "End" (`run.release`). A channel run, and any job for a device without
 * `private_retention`, keep today's job. The device side (session, scratch folder and worktree
 * removed with the window) is covered by `crates/hive5-core/tests/runner.rs`.
 */

let t: TestApp;
let base: string;
let pluginsDir: string;
let owner: AuthTokenResponse;
let orgId = '';

const channels = new Map<string, Channel>();
const fakeChat = {
  getChannel: async (id: string) => channels.get(id) ?? null,
  getMessage: async () => null,
  canRead: async () => true,
  canWrite: async () => true,
  getChannelUserIds: async () => [owner.user.id],
  postMessage: async (input: { channelId: string; threadId?: string | null }) => ({ id: crypto.randomUUID(), channelId: input.channelId, threadId: input.threadId ?? null }),
} as unknown as ChatService;

function channel(kind: Channel['kind']): Channel {
  const c = {
    id: crypto.randomUUID(),
    orgId,
    kind,
    name: 'c',
    topic: '',
    projectId: null,
    createdBy: owner.user.id,
    createdAt: new Date().toISOString(),
    archivedAt: null,
  } as unknown as Channel;
  channels.set(c.id, c);
  return c;
}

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

const FEATURES = ['seq', 'resume', 'approvals', 'steer', 'repo_paths', 'resume_window'];

async function deviceAgent(): Promise<{ device: RegisterDeviceResponse; agent: AgentDetails }> {
  const device = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: `Laptop ${crypto.randomUUID().slice(0, 4)}`, os: 'linux' })).body;
  const agent = (
    await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: `Coder ${crypto.randomUUID().slice(0, 4)}`, runnerTarget: `device:${device.device.id}`, permissions: 'full' })
  ).body.agent;
  return { device, agent };
}

/** a run in conversation `channelId` (or none); the device answers it and ends the turn */
async function deviceRun(dev: Device, agentId: string, channelId: string | null) {
  const agents = t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<{ runId: string; done: Promise<unknown> }> };
  const { runId, done } = await agents.runAgent(agentId, { prompt: 'Plan my week', actingUserId: owner.user.id, context: channelId ? { channelId } : {} });
  const start = await dev.next('run.start', (m) => m.job.runId === runId);
  dev.send({ t: 'run.accepted', runId, sandbox: 'bwrap' });
  dev.send({ t: 'run.done', runId, seq: 1, status: 'succeeded', result: 'Done', error: null, providerSessionId: `sess-${runId}` });
  await done;
  await t.bus.idle();
  return { runId, job: start.job };
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  t.services.provide('chat', fakeChat);
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ola@retention.test', 'Ola');
  orgId = (await t.identity.listOrgs(owner.user.id))[0]!.id;
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('retention of private conversations on the device (PLQ-595)', () => {
  it('a DM and a group DM job carry privateConversation with the window; a channel job and a run outside chat do not', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token, [...FEATURES, 'private_retention']);

    const dm = channel('dm');
    const dmRun = await deviceRun(dev, agent.id, dm.id);
    expect(dmRun.job.privateConversation).toEqual({ channelId: dm.id });
    expect(dmRun.job.resumeWindowMs).toBeGreaterThan(0);

    const group = channel('group_dm');
    expect((await deviceRun(dev, agent.id, group.id)).job.privateConversation).toEqual({ channelId: group.id });

    // a channel the chat module no longer knows counts as private (its content goes sooner)
    const gone = crypto.randomUUID();
    expect((await deviceRun(dev, agent.id, gone)).job.privateConversation).toEqual({ channelId: gone });

    expect((await deviceRun(dev, agent.id, channel('public').id)).job.privateConversation).toBeUndefined();
    expect((await deviceRun(dev, agent.id, channel('private').id)).job.privateConversation).toBeUndefined();
    expect((await deviceRun(dev, agent.id, null)).job.privateConversation).toBeUndefined();

    // "End" of a DM run reaches the device, which removes the run's content there at once
    const ended = await api<ReleaseRunResponse>('POST', `/api/agents/runs/${dmRun.runId}/release`, owner.token, {});
    expect(ended.body).toEqual({ runId: dmRun.runId, deviceNotified: true });
    await dev.next('run.release', (m) => m.runId === dmRun.runId);
    await dev.close();
  });

  it('a device without private_retention gets the job it knows (no privateConversation)', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token, FEATURES);
    const { job } = await deviceRun(dev, agent.id, channel('dm').id);
    expect(job.privateConversation).toBeUndefined();
    expect(job.resumeWindowMs).toBeGreaterThan(0);
    await dev.close();
  });
});
