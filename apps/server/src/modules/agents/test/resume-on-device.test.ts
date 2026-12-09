import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AgentDetails, AuthTokenResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-621: a provider session lives on the device (and Claude account) that created it. A chat
 * conversation that goes on on another of the person's devices starts a new session there (the
 * chat run carries the conversation in its prompt) instead of asking that device to resume a
 * session it does not have; back on the first device, its own session is resumed again.
 */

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

const FEATURES = ['seq', 'resume', 'approvals', 'steer', 'repo_paths', 'resume_window'];

async function device(name: string): Promise<{ id: string; dev: Device }> {
  const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name, os: 'linux' })).body;
  const dev = new Device();
  await dev.connect(reg.token, FEATURES);
  return { id: reg.device.id, dev };
}

/** one chat turn of conversation `key` on `deviceId`; the device ends it with its own session */
async function turn(dev: Device, deviceId: string, agentId: string, key: string) {
  const agents = t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<{ runId: string; done: Promise<unknown> }> };
  const { runId, done } = await agents.runAgent(agentId, { prompt: 'And now?', actingUserId: owner.user.id, runnerTarget: `device:${deviceId}`, context: { conversationKey: key } });
  const start = await dev.next('run.start', (m) => m.job.runId === runId);
  dev.send({ t: 'run.accepted', runId, sandbox: 'bwrap' });
  dev.send({ t: 'run.done', runId, seq: 1, status: 'succeeded', result: 'Done', error: null, providerSessionId: `sess-${runId}` });
  await done;
  await t.bus.idle();
  return { runId, resumed: start.job.resumeSessionId ?? null };
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ola@resume-device.test', 'Ola');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('a conversation resumes a provider session only on the device that has it (PLQ-621)', () => {
  it('another device starts a new session; each device resumes its own', async () => {
    const one = await device('Computer 1');
    const two = await device('Computer 2');
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Coder 621', permissions: 'full' })).body.agent;
    const key = `dm:${crypto.randomUUID()}`;

    const first = await turn(one.dev, one.id, agent.id, key);
    expect(first.resumed).toBeNull();
    // computer 2 has no session file of computer 1 (another device, maybe another Claude account)
    const second = await turn(two.dev, two.id, agent.id, key);
    expect(second.resumed).toBeNull();
    // each device goes on in its own session
    expect((await turn(one.dev, one.id, agent.id, key)).resumed).toBe(`sess-${first.runId}`);
    expect((await turn(two.dev, two.id, agent.id, key)).resumed).toBe(`sess-${second.runId}`);
    await one.dev.close();
    await two.dev.close();
  });
});
