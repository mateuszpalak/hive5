import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type {
  AgentDetails,
  AgentRunDetails,
  AuthTokenResponse,
  ChatConversationSummary,
  ClaudeCliSession,
  ClaudeCliSessionsResponse,
  ClaudeCliTranscript,
  ImportClaudeSessionResponse,
  LimitPause,
  RegisterDeviceResponse,
  RunnerServerMessage,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-436: Claude Code CLI conversations of a device — listed and read on the device only when the
 * owner asks, imported into a read-only DM tab, continued with `--resume` on that device; and
 * "Continue" after a device restart instead of resuming by itself.
 */

let t: TestApp;
let base: string;
let owner: AuthTokenResponse;
let other: AuthTokenResponse;
let pluginsDir: string;
let catalogDir: string;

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
  async connect(token: string, features: string[] = ['seq', 'resume', 'approvals', 'steer', 'local_sessions', 'claude_sessions']): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.2.0', os: 'macOS', protocol: 2, features, activeRuns: [] });
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  next<T extends RunnerServerMessage['t']>(type: T, pred: (m: Extract<RunnerServerMessage, { t: T }>) => boolean = () => true): Promise<Extract<RunnerServerMessage, { t: T }>> {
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

const SESSION_ID = '0b5a6a51-6f0e-4a4e-9d2b-3c1f2f6b7a10';
const session: ClaudeCliSession = {
  id: SESSION_ID,
  title: 'Fixing the payment tests',
  projectPath: '/Users/ewa/repo',
  gitBranch: 'main',
  lastActivityAt: '2026-11-01T10:00:05.000Z',
  messageCount: 3,
  entrypoint: 'cli',
};
const transcript: ClaudeCliTranscript = {
  session,
  messages: [
    { role: 'user', text: 'Fix the tests in the payments module @Ewa', at: '2026-11-01T10:00:01.000Z' },
    { role: 'assistant', text: 'Checking.\n\nDone.', at: '2026-11-01T10:00:02.000Z' },
    { role: 'user', text: 'Thanks', at: null },
  ],
  truncated: true,
};

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-claude-import-catalog-'));
  t = await createTestApp({ modules: ['agents', 'runners', 'chat'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ewa-cc@example.com', 'Ewa');
  other = await t.login('adam-cc@example.com', 'Adam');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

async function setup(): Promise<{ reg: RegisterDeviceResponse; dev: Device; agent: AgentDetails }> {
  const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: `Mac ${Math.random().toString(36).slice(2, 6)}`, os: 'macOS' })).body;
  const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Kontynuator', permissions: 'full' })).body.agent;
  const dev = new Device();
  await dev.connect(reg.token);
  await dev.next('device.settings');
  return { reg, dev, agent };
}

async function importIt(reg: RegisterDeviceResponse, dev: Device, agent: AgentDetails): Promise<ImportClaudeSessionResponse> {
  const pending = api<ImportClaudeSessionResponse>('POST', `/api/runners/devices/${reg.device.id}/claude-sessions/${SESSION_ID}/import`, owner.token, { agentId: agent.id });
  const ask = await dev.next('claude.read');
  expect(ask.sessionId).toBe(SESSION_ID);
  dev.send({ t: 'claude.read.result', requestId: ask.requestId, transcript });
  const res = await pending;
  expect(res.status).toBe(201);
  return res.body;
}

describe('Claude Code CLI import', () => {
  it('lists the conversations through the device, only for the owner, and never on its own', async () => {
    const { reg, dev } = await setup();
    // nothing is asked until someone opens the import
    expect(dev.messages.some((m) => m.t === 'claude.list')).toBe(false);
    await api('POST', `/api/runners/devices/${reg.device.id}/shares`, owner.token, { userId: other.user.id });
    expect((await api('GET', `/api/runners/devices/${reg.device.id}/claude-sessions`, other.token)).status).toBe(403);

    const listing = api<ClaudeCliSessionsResponse>('GET', `/api/runners/devices/${reg.device.id}/claude-sessions`, owner.token);
    const ask = await dev.next('claude.list');
    dev.send({ t: 'claude.list.result', requestId: ask.requestId, sessions: [session] });
    expect((await listing).body).toEqual({ deviceId: reg.device.id, sessions: [session] });

    // a device error is shown as such; an answer from another device is ignored (timeout not awaited here)
    const failing = api<{ error: { message: string } }>('GET', `/api/runners/devices/${reg.device.id}/claude-sessions`, owner.token);
    const ask2 = await dev.next('claude.list', (m) => m.requestId !== ask.requestId);
    dev.send({ t: 'claude.list.result', requestId: ask2.requestId, error: 'The Claude Code directory (~/.claude) was not found on the device' });
    const res = await failing;
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('~/.claude');
    await dev.close();
  });

  it('refuses devices that are offline or run an older hive5-core', async () => {
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: 'Stary Mac', os: 'macOS' })).body;
    expect((await api<{ error: { message: string } }>('GET', `/api/runners/devices/${reg.device.id}/claude-sessions`, owner.token)).body.error.message).toContain('offline');
    const dev = new Device();
    await dev.connect(reg.token, ['seq', 'resume', 'local_sessions']);
    await dev.next('device.settings');
    expect((await api<{ error: { message: string } }>('GET', `/api/runners/devices/${reg.device.id}/claude-sessions`, owner.token)).body.error.message).toContain('older hive5-core version');
    await dev.close();
  });

  it('imports into a read-only DM tab; "Continue in Hive5" resumes the session on the device in its folder', async () => {
    const { reg, dev, agent } = await setup();
    const out = await importIt(reg, dev, agent);
    expect(out).toMatchObject({ imported: 3, truncated: true });

    const tabs = (await api<{ conversations: ChatConversationSummary[] }>('GET', `/api/chat/channels/${out.channelId}/conversations`, owner.token)).body;
    const tab = tabs.conversations.find((c) => c.id === out.conversationId)!;
    expect(tab.title).toBe('Fixing the payment tests');
    expect(tab.unread).toBe(0);
    expect(tab.import).toMatchObject({ source: 'claude_code', deviceId: reg.device.id, sessionId: SESSION_ID, projectPath: '/Users/ewa/repo', importedBy: owner.user.id, continuedAt: null });

    const history = (
      await api<{ messages: { body: string; author: { kind: string }; mentions: unknown[]; createdAt: string }[] }>(
        'GET',
        `/api/chat/channels/${out.channelId}/messages?conversation=${out.conversationId}`,
        owner.token,
      )
    ).body.messages;
    expect(history.map((m) => m.author.kind).sort()).toEqual(['agent', 'user', 'user']);
    expect(history.every((m) => m.mentions.length === 0)).toBe(true);

    // read-only until continued: no message, no agent run
    const blocked = await api<{ error: { message: string } }>('POST', `/api/chat/channels/${out.channelId}/messages`, owner.token, { body: 'Dalej', conversationId: out.conversationId });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.message).toContain('Continue in Hive5');
    expect(dev.messages.some((m) => m.t === 'run.start')).toBe(false);
    // only the importer continues
    expect((await api('POST', `/api/chat/conversations/${out.conversationId}/continue`, other.token)).status).toBeGreaterThanOrEqual(403);

    const continued = await api<{ conversation: ChatConversationSummary }>('POST', `/api/chat/conversations/${out.conversationId}/continue`, owner.token);
    expect(continued.status).toBe(200);
    expect(continued.body.conversation.import?.continuedAt).toBeTruthy();

    expect((await api('POST', `/api/chat/channels/${out.channelId}/messages`, owner.token, { body: 'Finish the refactor', conversationId: out.conversationId })).status).toBe(201);
    const start = await dev.next('run.start');
    expect(start.job.resumeSessionId).toBe(SESSION_ID);
    expect(start.job.cwdSource).toBe('claude_session');
    expect(start.job.actingUserId).toBe(owner.user.id);
    // the imported history is already in the Claude session: the prompt does not repeat it
    expect(start.job.prompt).not.toContain('payments module');
    dev.send({ t: 'run.accepted', runId: start.job.runId });
    dev.send({ t: 'run.done', runId: start.job.runId, seq: 1, status: 'succeeded', result: 'Zrobione', error: null, providerSessionId: SESSION_ID });
    await waitFor(async () => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${start.job.runId}`, owner.token)).body.run.status === 'succeeded');
    await dev.close();
  });

  it('a device restart mid-turn waits for "Continue", which resumes the provider session', async () => {
    const { reg, dev } = await setup();
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'On the device', runnerTarget: `device:${reg.device.id}`, permissions: 'full' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Long work' })).body.run.id;
    const start = await dev.next('run.start', (m) => m.job.runId === runId);
    // no recovery prompt: an interrupted turn does not resume by itself
    expect(start.job.recoveryPrompt ?? null).toBeNull();
    dev.send({ t: 'run.accepted', runId });
    dev.send({ t: 'run.done', runId, seq: 1, status: 'failed', result: null, error: 'Interrupted by a hive5-core restart', providerSessionId: 'cs-restart', reason: 'restart' });

    const pause = await waitFor(async () => (await api<{ pause: LimitPause | null }>('GET', `/api/agents/runs/${runId}/limit-pause`, owner.token)).body.pause);
    expect(pause).toMatchObject({ reason: 'restart', status: 'pending' });
    await waitFor(async () => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, owner.token)).body.run.status === 'blocked');
    // only continue or cancel
    expect((await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, owner.token, { action: 'after_reset' })).status).toBe(400);

    expect((await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, owner.token, { action: 'continue' })).status).toBe(200);
    const again = await dev.next('run.start', (m) => m.job.runId === runId && m !== start);
    expect(again.job.resumeSessionId).toBe('cs-restart');
    expect(again.job.prompt).toContain('restart');
    dev.send({ t: 'run.accepted', runId });
    dev.send({ t: 'run.done', runId, seq: 2, status: 'succeeded', result: 'Finished', error: null, providerSessionId: 'cs-restart' });
    await waitFor(async () => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, owner.token)).body.run.status === 'succeeded');
    await dev.close();
  });
});
