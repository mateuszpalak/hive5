import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunDetails, AgentRunWorkSummary, AuthTokenResponse, Channel, ChatService, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { redactRun, runAccessLevelWith, type RunAccessDeps, type RunAccessTarget } from '../access.ts';

/**
 * PLQ-607 (PLQ-604 a2, b1, c1, d1; D11 generalised): the content of a run is for its participants
 * (the person who started it, the executor, the members of the DM it ran in); admins and the
 * agent's owner see status, error, usage and cost; readers of the channel and org members (for
 * task / workflow / automation runs) see that it ran; nobody else sees anything.
 */

const ME = '11111111-1111-4111-8111-111111111111';
const EXEC = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const OWNER = '44444444-4444-4444-8444-444444444444';
const AGENT = '55555555-5555-4555-8555-555555555555';

describe('run access level (pure)', () => {
  const target = (context: Record<string, unknown> = {}): RunAccessTarget => ({ id: crypto.randomUUID(), orgId: 'o', agentId: AGENT, actingUserId: ME, executorUserId: EXEC, context });
  const deps = (over: Partial<RunAccessDeps> & { channel?: { canRead: boolean; direct: boolean } } = {}): RunAccessDeps => ({
    checkChannel: async () => over.channel ?? { canRead: false, direct: false },
    agentOwner: async () => OWNER,
    ...(over.shared ? { shared: over.shared } : {}),
  });
  const level = (run: RunAccessTarget, userId: Id, role: 'owner' | 'admin' | 'member' | null, d = deps()) => runAccessLevelWith(run, { userId, role }, d);

  it('the acting user and the executor read the content; nobody outside the org sees anything', async () => {
    expect(await level(target(), ME, 'member')).toBe('content');
    expect(await level(target(), EXEC, 'member')).toBe('content');
    expect(await level(target(), ME, null)).toBe('none');
  });

  it('a DM: its members read it (D11); admins see usage only; other members nothing', async () => {
    const run = target({ channelId: 'dm' });
    expect(await level(run, OTHER, 'member', deps({ channel: { canRead: true, direct: true } }))).toBe('content');
    expect(await level(run, OTHER, 'admin', deps({ channel: { canRead: false, direct: true } }))).toBe('usage');
    expect(await level(run, OTHER, 'member', deps({ channel: { canRead: false, direct: true } }))).toBe('none');
  });

  it('a channel: its readers see that the agent worked (status), admins and the agent owner usage, never content', async () => {
    const run = target({ channelId: 'ch' });
    expect(await level(run, OTHER, 'member', deps({ channel: { canRead: true, direct: false } }))).toBe('status');
    expect(await level(run, OTHER, 'owner', deps({ channel: { canRead: true, direct: false } }))).toBe('usage');
    expect(await level(run, OWNER, 'member', deps({ channel: { canRead: false, direct: false } }))).toBe('usage');
    expect(await level(run, OTHER, 'member', deps({ channel: { canRead: false, direct: false } }))).toBe('none');
  });

  it('task, workflow and automation runs: org members see the status; a manual run nothing', async () => {
    for (const context of [{ taskId: 't' }, { workflowRunId: 'w' }, { automationId: 'a' }]) expect(await level(target(context), OTHER, 'member')).toBe('status');
    expect(await level(target({ trigger: 'manual' }), OTHER, 'member')).toBe('none');
    expect(await level(target({ trigger: 'manual' }), OTHER, 'admin')).toBe('usage');
  });

  it('the sharing hook grants the content (PLQ-604 PR 3 plugs into it)', async () => {
    const shared = async (_run: RunAccessTarget, userId: Id) => userId === OTHER;
    expect(await level(target({ channelId: 'ch' }), OTHER, 'member', deps({ shared }))).toBe('content');
  });

  it('a redacted run keeps where it belongs and its status, not what it was about', () => {
    const run = {
      id: 'r',
      agentId: AGENT,
      orgId: 'o',
      actingUserId: ME,
      status: 'failed',
      prompt: 'secret prompt',
      result: 'secret result',
      error: 'boom',
      usage: null,
      startedAt: '2026-12-04T00:00:00Z',
      finishedAt: null,
      context: { channelId: 'ch', taskId: 't', runTitle: 'Mention: secret', transcript: 'secret', attachments: [] },
    } as const;
    const asAdmin = redactRun({ ...run, context: { ...run.context } } as never as AgentRunDetails, 'usage');
    expect(asAdmin).toMatchObject({ prompt: '', result: null, error: 'boom', privateView: 'usage', context: { channelId: 'ch', taskId: 't' } });
    expect(asAdmin.context).not.toHaveProperty('runTitle');
    expect(asAdmin.context).not.toHaveProperty('transcript');
    expect(redactRun({ ...run, context: { ...run.context } } as never as AgentRunDetails, 'status')).toMatchObject({ error: null, privateView: 'status' });
  });
});

let t: TestApp;
let pluginsDir: string;
/** ala: org owner (admin) · bartek: starts the runs · cezary: reads the channel · dorota: owns the agent · eryk: another member */
let ala: AuthTokenResponse;
let bartek: AuthTokenResponse;
let cezary: AuthTokenResponse;
let dorota: AuthTokenResponse;
let eryk: AuthTokenResponse;
let agentId: Id;
let orgId: Id;

const channels = new Map<string, { kind: Channel['kind']; members: string[] }>();
const fakeChat = {
  getChannel: async (id: string) => (channels.has(id) ? { id, orgId, kind: channels.get(id)!.kind } : null),
  canRead: async (userId: string, id: string) => {
    const c = channels.get(id);
    return Boolean(c && (c.kind === 'public' || c.members.includes(userId)));
  },
  canWrite: async (userId: string, id: string) => Boolean(channels.get(id)?.members.includes(userId)),
  getChannelUserIds: async (id: string) => channels.get(id)?.members ?? [],
  postMessage: async (input: { channelId: string }) => ({ id: crypto.randomUUID(), channelId: input.channelId, threadId: null }),
  getMessage: async () => null,
} as unknown as ChatService;

function channel(kind: Channel['kind'], members: string[]): string {
  const id = crypto.randomUUID();
  channels.set(id, { kind, members });
  return id;
}

type Handle = { runId: Id; done: Promise<{ status: string }> };
const agents = () => t.services.agents as unknown as { runAgent(id: Id, o: unknown): Promise<Handle>; canReadRun(userId: Id, runId: Id): Promise<boolean> };

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function run(context: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Id> {
  const h = await agents().runAgent(agentId, { prompt: 'the secret prompt', actingUserId: bartek.user.id, context: { ...context, runTitle: 'Secret title' }, ...extra });
  await h.done;
  await t.bus.idle();
  return h.runId;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'dashboard'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.services.provide('chat', fakeChat);
  ala = await t.login('ala@participants.test', 'Ala');
  bartek = await t.login('bartek@participants.test', 'Bartek');
  cezary = await t.login('cezary@participants.test', 'Cezary');
  dorota = await t.login('dorota@participants.test', 'Dorota');
  eryk = await t.login('eryk@participants.test', 'Eryk');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  expect(await t.identity.getOrgRole(dorota.user.id, orgId)).toBe('member');
  agentId = (await api<{ agent: { id: Id } }>('POST', '/api/agents', dorota.token, { name: 'Private worker', permissions: 'full' })).body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  fakeState().connected = true;
});

describe('a channel run (b1, d1)', () => {
  it('the run page: content for its participant, status for readers of the channel, usage for admins and the agent owner', async () => {
    const ch = channel('public', [bartek.user.id, cezary.user.id]);
    const runId = await run({ channelId: ch });
    const detail = (token: string) => api<{ run: AgentRunDetails; events: unknown[] }>('GET', `/api/agents/runs/${runId}`, token);

    const own = await detail(bartek.token);
    expect(own.status).toBe(200);
    expect(own.body.run.prompt).toBe('the secret prompt');
    expect(own.body.run.privateView).toBeUndefined();
    expect(own.body.events.length).toBeGreaterThan(0);

    const reader = await detail(cezary.token);
    expect(reader.status).toBe(200);
    expect(reader.body.run).toMatchObject({ privateView: 'status', prompt: '', result: null, error: null, status: 'succeeded' });
    expect(reader.body.run.context).not.toHaveProperty('runTitle');
    expect(reader.body.events).toEqual([]);
    for (const token of [ala.token, dorota.token]) expect((await detail(token)).body.run).toMatchObject({ privateView: 'usage', prompt: '', result: null });
    // eryk reads the public channel too (it is public): a reader like cezary
    expect((await detail(eryk.token)).body.run.privateView).toBe('status');

    // usage and cost: the participant, admins and the agent's owner (unchanged), not a reader
    expect((await api('GET', `/api/agents/runs/${runId}/usage`, bartek.token)).status).toBe(200);
    expect((await api('GET', `/api/agents/runs/${runId}/usage`, ala.token)).status).toBe(200);
    expect((await api('GET', `/api/agents/runs/${runId}/usage`, dorota.token)).status).toBe(200);
    expect((await api('GET', `/api/agents/runs/${runId}/usage`, cezary.token)).status).toBe(404);
  });

  it('every route with run content answers 404 to a non-participant, and serves the participant', async () => {
    const ch = channel('public', [bartek.user.id, cezary.user.id]);
    const runId = await run({ channelId: ch });
    const routes = [
      `/api/agents/runs/${runId}/activity`,
      `/api/agents/runs/${runId}/decisions`,
      `/api/agents/runs/${runId}/plans`,
      `/api/agents/runs/${runId}/tool-refusals`,
      `/api/agents/runs/${runId}/review`,
      `/api/agents/runs/${runId}/comments`,
    ];
    for (const url of routes) {
      expect((await api('GET', url, bartek.token)).status, `${url} for the participant`).toBe(200);
      for (const who of [cezary, ala, dorota]) expect((await api('GET', url, who.token)).status, `${url} for ${who.user.name}`).toBe(404);
    }
    // the live stream: the participant only
    expect(await t.bus.authorizeTopic(bartek.user.id, `agent.run:${runId}`)).toBe(true);
    for (const who of [cezary, ala, dorota]) expect(await t.bus.authorizeTopic(who.user.id, `agent.run:${runId}`)).toBe(false);
    // other modules ask the same rule (automation trigger "agent finished", A2A)
    expect(await agents().canReadRun(bartek.user.id, runId)).toBe(true);
    expect(await agents().canReadRun(ala.user.id, runId)).toBe(false);
    // the limit pause is about money, not content: whoever sees the run may look at it
    expect((await api('GET', `/api/agents/runs/${runId}/limit-pause`, ala.token)).status).toBe(200);
  });

  it('lists: the participant sees the run, others a private row without the prompt; an outsider of a private channel nothing', async () => {
    const priv = channel('private', [bartek.user.id, cezary.user.id]);
    const runId = await run({ channelId: priv });
    const row = async (token: string) => (await api<{ runs: AgentRunDetails[] }>('GET', `/api/agents/${agentId}/runs`, token)).body.runs.find((r) => r.id === runId);
    expect(await row(bartek.token)).toMatchObject({ prompt: 'the secret prompt' });
    expect(await row(cezary.token)).toMatchObject({ privateView: 'status', prompt: '' });
    expect(await row(ala.token)).toMatchObject({ privateView: 'usage', prompt: '' });
    expect(await row(dorota.token)).toMatchObject({ privateView: 'usage', prompt: '' });
    // eryk cannot read the private channel and has no other right to the run
    expect(await row(eryk.token)).toBeUndefined();
    expect((await api('GET', `/api/agents/runs/${runId}`, eryk.token)).status).toBe(404);
    const all = (await api<{ runs: AgentRunDetails[] }>('GET', '/api/agents/runs', cezary.token)).body.runs.find((r) => r.id === runId);
    expect(all).toMatchObject({ privateView: 'status', prompt: '' });
  });

  it('chat work summaries: steps for the participant, "worked N s" for readers', async () => {
    const ch = channel('public', [bartek.user.id, cezary.user.id]);
    const runId = await run({ channelId: ch });
    type Res = { summaries: AgentRunWorkSummary[] };
    const mine = (await api<Res>('GET', `/api/agents/runs/summaries?ids=${runId}`, bartek.token)).body.summaries[0];
    expect(mine?.private).toBeUndefined();
    const reader = (await api<Res>('GET', `/api/agents/runs/summaries?ids=${runId}`, cezary.token)).body.summaries[0];
    expect(reader).toMatchObject({ runId, private: true, steps: 0, tools: [], current: null, single: null, status: 'succeeded' });
    expect(reader?.finishedAt).toBeTruthy();
  });

  it('`agent.run.finished` (with the result) goes to the participants only', async () => {
    const audiences: unknown[] = [];
    const off = t.bus.on('agent.run.finished', (p, meta) => void audiences.push([p.runId, meta.audience]));
    const ch = channel('public', [bartek.user.id, cezary.user.id]);
    const runId = await run({ channelId: ch });
    off();
    expect(audiences).toEqual([[runId, { users: [bartek.user.id] }]]);
  });
});

describe('task, workflow and automation runs (c1)', () => {
  it('org members see that a task run ran, not its content; the dashboard shows its result only to its participant', async () => {
    const runId = await run({ taskId: crypto.randomUUID() });
    const asEryk = await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, eryk.token);
    expect(asEryk.body.run).toMatchObject({ privateView: 'status', prompt: '', result: null });
    expect((await api('GET', `/api/agents/runs/${runId}/activity`, eryk.token)).status).toBe(404);

    type Dash = { activity: { key: string; detail?: string }[] };
    const item = async (token: string) => (await api<Dash>('GET', '/api/dashboard', token)).body.activity.find((a) => a.key === `agent_run:${runId}`);
    const own = await item(bartek.token);
    expect(own).toBeDefined();
    expect(own?.detail).toBeTruthy();
    const other = await item(eryk.token);
    expect(other).toBeDefined();
    expect(other).not.toHaveProperty('detail');
    expect(await item(ala.token)).not.toHaveProperty('detail');
  });
});

describe('a handed-off run and a DM (D11)', () => {
  it('the executor reads the run it works on; the members of a group DM read its runs; an admin does not', async () => {
    const handed = await run({ trigger: 'manual' }, { executorUserId: cezary.user.id });
    expect((await api('GET', `/api/agents/runs/${handed}/activity`, cezary.token)).status).toBe(200);
    expect((await api('GET', `/api/agents/runs/${handed}/activity`, eryk.token)).status).toBe(404);

    const group = channel('group_dm', [bartek.user.id, eryk.user.id]);
    const inGroup = await run({ channelId: group });
    expect((await api('GET', `/api/agents/runs/${inGroup}/activity`, eryk.token)).status).toBe(200);
    expect((await api('GET', `/api/agents/runs/${inGroup}/activity`, ala.token)).status).toBe(404);
    expect((await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${inGroup}`, ala.token)).body.run.privateView).toBe('usage');
    expect((await api('GET', `/api/agents/runs/${inGroup}`, cezary.token)).status).toBe(404);
  });
});
