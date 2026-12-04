import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  exhaustedLimitWindow,
  payerBlockReason,
  resolveRunPayer,
  type AgentRunDetails,
  type AgentRunWorkSummary,
  type AuthTokenResponse,
  type Channel,
  type ChatService,
  type Handoff,
  type Id,
  type Message,
  type UsageReport,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/** PLQ-414 "shared agent, the caller pays": who pays for a run, and no silent fallback. */

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('payer rules (pure)', () => {
  it('the caller pays; a handoff executor pays; workflows / automations pay from their acting user', () => {
    expect(resolveRunPayer({ actingUserId: A })).toEqual({ userId: A, rule: 'caller' });
    expect(resolveRunPayer({ actingUserId: A, executorUserId: null, context: { channelId: 'c' } as never })).toEqual({ userId: A, rule: 'caller' });
    expect(resolveRunPayer({ actingUserId: A, executorUserId: B })).toEqual({ userId: B, rule: 'handoff' });
    expect(resolveRunPayer({ actingUserId: A, executorUserId: A })).toEqual({ userId: A, rule: 'caller' });
    expect(resolveRunPayer({ actingUserId: A, context: { workflowRunId: 'w' } })).toEqual({ userId: A, rule: 'workflow' });
    expect(resolveRunPayer({ actingUserId: A, executorUserId: B, context: { workflowRunId: 'w' } })).toEqual({ userId: B, rule: 'handoff' });
    expect(resolveRunPayer({ actingUserId: A, context: { automationId: 'a' } })).toEqual({ userId: A, rule: 'automation_owner' });
  });

  it('recognises a payer without account or limit', () => {
    // Polish errors stored by older server versions still count
    expect(payerBlockReason('Wyczerpano limit użycia konta Claude. Poczekaj na reset limitu.')).toBe('limit');
    expect(payerBlockReason('Your limit for Claude is used up (5 hours, resets 12:00).')).toBe('limit');
    expect(payerBlockReason('The person starting the agent has no connected Claude account; connect it in Settings → AI accounts.')).toBe('no_account');
    expect(payerBlockReason('File not found')).toBeNull();
    expect(payerBlockReason(null)).toBeNull();
  });

  it('finds an exhausted 5 h / 7 day window that has not reset yet', () => {
    const now = new Date('2026-11-27T12:00:00Z');
    const w = (id: string, usedPercent: number | null, resetsAt: string | null) => ({ windows: [{ id, label: id, usedPercent, resetsAt }] });
    expect(exhaustedLimitWindow(w('five_hour', 100, '2026-11-27T13:00:00Z'), now)).toMatchObject({ id: 'five_hour' });
    expect(exhaustedLimitWindow(w('seven_day', 100, '2026-11-30T00:00:00Z'), now)).toMatchObject({ id: 'seven_day' });
    expect(exhaustedLimitWindow(w('five_hour', 100, '2026-11-27T11:00:00Z'), now)).toBeNull(); // already reset
    expect(exhaustedLimitWindow(w('five_hour', 99, '2026-11-27T13:00:00Z'), now)).toBeNull();
    expect(exhaustedLimitWindow(w('five_hour', 100, null), now)).toBeNull();
    expect(exhaustedLimitWindow(w('seven_day_opus', 100, '2026-11-30T00:00:00Z'), now)).toBeNull();
    expect(exhaustedLimitWindow(null, now)).toBeNull();
  });
});

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse;
let bartek: AuthTokenResponse;
let cezary: AuthTokenResponse;
let orgId = '';
let agentId: Id;

const channels = new Map<string, Channel & { members: string[] }>();
const messages = new Map<string, Message>();
const posted: { channelId: string; threadId: string | null; conversationId: string | null; body: string; metadata: Record<string, unknown> }[] = [];
/** DM tabs that exist (PLQ-407); posting into another one fails like the chat module does */
const tabs = new Set<string>();

const fakeChat = {
  getMessage: async (id: string) => messages.get(id) ?? null,
  getChannel: async (id: string) => channels.get(id) ?? null,
  canRead: async (userId: string, id: string) => {
    const c = channels.get(id);
    return Boolean(c && (c.kind === 'public' || c.members.includes(userId)));
  },
  canWrite: async (userId: string, id: string) => fakeChat.canRead(userId, id),
  postMessage: async (input: { channelId: string; threadId?: string | null; conversationId?: string | null; body: string; metadata?: Record<string, unknown> }) => {
    if (input.conversationId && !tabs.has(input.conversationId)) throw new Error('Unknown conversation');
    posted.push({ channelId: input.channelId, threadId: input.threadId ?? null, conversationId: input.conversationId ?? null, body: input.body, metadata: input.metadata ?? {} });
    return { id: crypto.randomUUID(), channelId: input.channelId, threadId: input.threadId ?? null };
  },
  ensureDirectChannel: async () => ({ channelId: crypto.randomUUID() }),
  getChannelUserIds: async (id: string) => channels.get(id)?.members ?? [],
} as unknown as ChatService;

function channel(kind: Channel['kind'], members: string[]): Channel & { members: string[] } {
  const c = {
    id: crypto.randomUUID(),
    orgId,
    kind,
    name: 'general',
    topic: '',
    projectId: null,
    createdBy: members[0],
    createdAt: new Date().toISOString(),
    archivedAt: null,
    members,
  } as unknown as Channel & { members: string[] };
  channels.set(c.id, c);
  return c;
}

type Handle = { runId: string; done: Promise<{ status: string; result: string | null; error: string | null }> };
const agents = () => t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<Handle> };

/** a chat turn the way the chat module starts it: acting user = the message author */
async function chatTurn(ch: Channel, authorId: string, body: string, threadId: string | null = null, conversationId: string | null = null): Promise<Handle> {
  const m = {
    id: crypto.randomUUID(),
    channelId: ch.id,
    threadId,
    author: { kind: 'user', id: authorId },
    body,
    mentions: [],
    attachments: [],
    reactions: [],
    metadata: {},
    editedAt: null,
    deletedAt: null,
    createdAt: new Date().toISOString(),
  } as unknown as Message;
  messages.set(m.id, m);
  return agents().runAgent(agentId, {
    prompt: body,
    actingUserId: authorId,
    context: {
      channelId: ch.id,
      ...(threadId ? { threadId } : {}),
      ...(conversationId ? { conversationId, conversationKey: `chat:${ch.id}:${conversationId}` } : {}),
      chatMessageId: m.id,
      transcript: body,
    },
  });
}

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 5000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timeout');
}

const runOf = async (runId: string, token = ala.token) => {
  await t.bus.idle();
  return (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, token)).body.run;
};

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'team', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk', HIVE_TEAM_BACKGROUND: '0' } });
  t.services.provide('chat', fakeChat);
  ala = await t.login('ala@payer.test', 'Ala');
  bartek = await t.login('bartek@payer.test', 'Bartek');
  cezary = await t.login('cezary@payer.test', 'Cezary');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  const res = await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Shared', permissions: 'full' });
  agentId = res.body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

const limitsAt = (usedPercent: number) => ({
  provider: 'claude',
  windows: [{ id: 'five_hour', label: '5 hours', usedPercent, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
  fetchedAt: new Date().toISOString(),
  stale: false,
});

beforeEach(async () => {
  fakeState().connected = true;
  fakeState().sessions.length = 0;
  posted.length = 0;
  await t.services.get('providers').recordLimits(bartek.user.id, 'claude', limitsAt(10));
});

describe('shared agent, the caller pays (server)', () => {
  it('a channel @mention and a thread reply are paid by whoever wrote the message', async () => {
    const ch = channel('public', [ala.user.id, bartek.user.id]);
    const byBartek = await chatTurn(ch, bartek.user.id, 'usage');
    expect((await byBartek.done).status).toBe('succeeded');
    const run = await runOf(byBartek.runId);
    expect(run.executorUserId ?? null).toBeNull();
    expect(run.payer).toEqual({ userId: bartek.user.id, name: 'Bartek', rule: 'caller' });
    // a reply in the thread by Ala → Ala pays, not the person who started the thread
    const reply = await chatTurn(ch, ala.user.id, 'usage', crypto.randomUUID());
    await reply.done;
    expect((await runOf(reply.runId)).payer).toMatchObject({ userId: ala.user.id, rule: 'caller' });

    // per-turn usage is recorded on the payer; the agent's owner (admin here) sees it per person
    await t.bus.idle();
    const usage = (await api<UsageReport & { perRun: { runId: string; payer: { userId: string; name: string | null } }[] }>('GET', `/api/agents/${agentId}/usage?days=1`, ala.token)).body;
    const people = Object.fromEntries(usage.perUser.map((u) => [u.name, u.totals.turns]));
    expect(people['Bartek']).toBeGreaterThan(0);
    expect(people['Ala']).toBeGreaterThan(0);
    expect(usage.perRun.find((r) => r.runId === byBartek.runId)?.payer).toMatchObject({ userId: bartek.user.id, name: 'Bartek' });
    // Bartek's own usage view counts only his turns
    const mine = (await api<UsageReport>('GET', '/api/agents/usage?days=1', bartek.token)).body;
    expect(mine.perUser.map((u) => u.userId)).toEqual([bartek.user.id]);
  });

  it('an exhausted limit fails fast on the caller (no fallback to another account) and the run can be handed off into the conversation', async () => {
    const ch = channel('public', [ala.user.id, bartek.user.id, cezary.user.id]);
    const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
    await t.services
      .get('providers')
      .recordLimits(bartek.user.id, 'claude', { provider: 'claude', windows: [{ id: 'five_hour', label: '5 hours', usedPercent: 100, resetsAt }], fetchedAt: new Date().toISOString(), stale: false });

    const blocked = await chatTurn(ch, bartek.user.id, 'Do a review', crypto.randomUUID());
    const done = await blocked.done;
    expect(done.status).toBe('failed');
    expect(payerBlockReason(done.error)).toBe('limit');
    expect(done.error).toContain('Hand off');
    // nothing ran: on nobody's account
    expect(fakeState().sessions).toHaveLength(0);
    const run = await runOf(blocked.runId);
    expect(run.payer).toMatchObject({ userId: bartek.user.id, rule: 'caller' });

    // others in the same channel are not affected: each caller pays with their own limit
    const byCezary = await chatTurn(ch, cezary.user.id, 'hey');
    expect((await byCezary.done).status).toBe('succeeded');

    // Bartek hands the failed turn to Ala ("Hand off…"), she accepts → runs on her account
    await api('PUT', '/api/team/settings', ala.token, { acceptsRequests: true });
    const req = await api<{ handoff: Handoff }>('POST', '/api/team/handoffs', bartek.token, { executorId: ala.user.id, source: { kind: 'run', id: blocked.runId } });
    expect(req.status).toBe(201);
    expect(req.body.handoff.source).toMatchObject({ kind: 'chat', channelId: ch.id, threadId: run.context.threadId });
    expect((await api('POST', '/api/team/handoffs', cezary.token, { executorId: ala.user.id, source: { kind: 'run', id: blocked.runId } })).status).toBe(403);
    const accepted = await api<{ handoff: Handoff }>('POST', `/api/team/handoffs/${req.body.handoff.id}/decide`, ala.token, { decision: 'accept', runnerTarget: 'server' });
    expect(accepted.body.handoff.status).toBe('running');
    const handedRun = await runOf(accepted.body.handoff.runId!, bartek.token);
    expect(handedRun).toMatchObject({ actingUserId: bartek.user.id, executorUserId: ala.user.id, payer: { userId: ala.user.id, name: 'Ala', rule: 'handoff' } });
    // the answer goes back to the same thread, marked with whose limit paid
    const answer = await waitFor(async () => posted.find((p) => p.metadata['handoffId'] === req.body.handoff.id));
    expect(answer).toMatchObject({ channelId: ch.id, threadId: run.context.threadId, metadata: { payerId: ala.user.id, executorId: ala.user.id } });
  });

  it('a caller without a connected account gets a handoff offer, not someone else’s account', async () => {
    fakeState().connected = false;
    const ch = channel('public', [cezary.user.id]);
    const h = await chatTurn(ch, cezary.user.id, 'hey');
    const done = await h.done;
    expect(done.status).toBe('failed');
    expect(payerBlockReason(done.error)).toBe('no_account');
  });

  it('the up-front limit check also blocks a run on the payer’s own device (no fallback to the server)', async () => {
    const reg = await api<{ device: { id: string } }>('POST', '/api/runners/devices', bartek.token, { name: 'Bartek laptop', os: 'linux' });
    expect(reg.status).toBe(201);
    await t.services.get('providers').recordLimits(bartek.user.id, 'claude', limitsAt(100));
    const h = await agents().runAgent(agentId, { prompt: 'hey', actingUserId: bartek.user.id, runnerTarget: `device:${reg.body.device.id}` });
    const done = await h.done;
    // blocked at once, not left waiting for the device, not moved to the server
    expect(done.status).toBe('failed');
    expect(payerBlockReason(done.error)).toBe('limit');
    expect(fakeState().sessions).toHaveLength(0);
    const run = await runOf(h.runId, bartek.token);
    expect(run.runner).toBe(`device:${reg.body.device.id}`);
    expect(run.status).toBe('failed');
  });
});

describe('handoffs from DM tabs (PLQ-414 × PLQ-407)', () => {
  it('the handed-off answer lands in the tab of the DM it came from; a closed-for-good tab falls back to the main one', async () => {
    await api('PUT', '/api/team/settings', ala.token, { acceptsRequests: true });
    const dm = channel('dm', [bartek.user.id]);
    const tab = crypto.randomUUID();
    tabs.add(tab);
    await t.services.get('providers').recordLimits(bartek.user.id, 'claude', limitsAt(100));
    const blocked = await chatTurn(dm, bartek.user.id, 'Do a review', null, tab);
    expect(payerBlockReason((await blocked.done).error)).toBe('limit');

    // the payer-blocked turn ("Hand off…" on the message) → back into the same tab
    const req = await api<{ handoff: Handoff }>('POST', '/api/team/handoffs', bartek.token, { executorId: ala.user.id, source: { kind: 'run', id: blocked.runId } });
    expect(req.status).toBe(201);
    expect(req.body.handoff.source).toMatchObject({ kind: 'chat', channelId: dm.id, conversationId: tab, link: `/chat/${dm.id}?c=${tab}` });
    const accepted = await api<{ handoff: Handoff }>('POST', `/api/team/handoffs/${req.body.handoff.id}/decide`, ala.token, { decision: 'accept', runnerTarget: 'server' });
    expect((await runOf(accepted.body.handoff.runId!, bartek.token)).context).toMatchObject({ conversationId: tab });
    const answer = await waitFor(async () => posted.find((p) => p.metadata['handoffId'] === req.body.handoff.id));
    expect(answer).toMatchObject({ channelId: dm.id, conversationId: tab });

    // the conversation menu of a DM tab ("Hand off…"): the tab travels with the request
    const gone = crypto.randomUUID();
    const fromMenu = await api<{ handoff: Handoff }>('POST', '/api/team/handoffs', bartek.token, {
      executorId: ala.user.id,
      agentId,
      prompt: 'hey',
      source: { kind: 'chat', channelId: dm.id, threadId: null, conversationId: gone },
    });
    expect(fromMenu.status).toBe(201);
    expect(fromMenu.body.handoff.source).toMatchObject({ conversationId: gone });
    await api('POST', `/api/team/handoffs/${fromMenu.body.handoff.id}/decide`, ala.token, { decision: 'accept', runnerTarget: 'server' });
    // that tab does not exist (any more): the answer is not lost, it goes to the main tab
    const fallback = await waitFor(async () => posted.find((p) => p.metadata['handoffId'] === fromMenu.body.handoff.id));
    expect(fallback).toMatchObject({ channelId: dm.id, conversationId: null });
  });
});

describe('admins and private conversations (PLQ-414)', () => {
  it('admins see usage and cost of other people’s DM runs, never their content', async () => {
    const dm = channel('dm', [bartek.user.id]);
    const inDm = await chatTurn(dm, bartek.user.id, 'usage');
    expect((await inDm.done).status).toBe('succeeded');
    await t.bus.idle();
    // Ala is the org owner (admin): no prompt / transcript / activity of Bartek's DM (PLQ-607:
    // she sees that it ran, its status and usage, as `privateView: 'usage'`)
    const asAdmin = await api<{ run: AgentRunDetails; events: unknown[]; approvals: unknown[] }>('GET', `/api/agents/runs/${inDm.runId}`, ala.token);
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.run).toMatchObject({ privateView: 'usage', prompt: '', result: null, cwd: null, status: 'succeeded' });
    // where the run belongs stays, what it was about (title, transcript, attachments) does not
    expect(asAdmin.body.run.context['channelId']).toBe(dm.id);
    expect(Object.keys(asAdmin.body.run.context).filter((k) => !['channelId', 'threadId', 'trigger', 'provenance', 'projectId', 'taskId'].includes(k))).toEqual([]);
    expect(asAdmin.body.events).toEqual([]);
    expect(asAdmin.body.approvals).toEqual([]);
    expect((await api('GET', `/api/agents/runs/${inDm.runId}/activity`, ala.token)).status).toBe(404);
    const listed = (await api<{ runs: AgentRunDetails[] }>('GET', `/api/agents/${agentId}/runs`, ala.token)).body.runs.find((r) => r.id === inDm.runId);
    expect(listed).toMatchObject({ privateView: 'usage', prompt: '', result: null });
    // …but usage and cost stay visible to her
    const usage = await api<{ totals: { turns: number } }>('GET', `/api/agents/runs/${inDm.runId}/usage`, ala.token);
    expect(usage.status).toBe(200);
    expect(usage.body.totals.turns).toBeGreaterThan(0);
    const report = (await api<UsageReport & { perRun: { runId: string; prompt: string; private: boolean; payer?: { userId: string } }[] }>('GET', `/api/agents/${agentId}/usage?days=1`, ala.token))
      .body;
    expect(report.perRun.find((r) => r.runId === inDm.runId)).toMatchObject({ prompt: '', private: true, payer: { userId: bartek.user.id } });
    expect(report.perUser.some((u) => u.userId === bartek.user.id)).toBe(true);
    // Bartek himself sees everything; another member nothing
    expect((await api('GET', `/api/agents/runs/${inDm.runId}`, bartek.token)).status).toBe(200);
    expect((await api('GET', `/api/agents/runs/${inDm.runId}`, cezary.token)).status).toBe(404);
    expect((await api('GET', `/api/agents/runs/${inDm.runId}/usage`, cezary.token)).status).toBe(404);

    // PLQ-607 (D11 generalised): channel runs the same: an admin sees status and usage, not content
    const priv = channel('private', [bartek.user.id]);
    const inChannel = await chatTurn(priv, bartek.user.id, 'hey');
    await inChannel.done;
    const channelRun = await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${inChannel.runId}`, ala.token);
    expect(channelRun.status).toBe(200);
    expect(channelRun.body.run).toMatchObject({ privateView: 'usage', prompt: '' });
    expect((await api('GET', `/api/agents/runs/${inChannel.runId}/activity`, ala.token)).status).toBe(404);
  });

  it("W1: work summaries of chat replies: steps only for the run's participants (PLQ-607)", async () => {
    const dm = channel('dm', [bartek.user.id]);
    const inDm = await chatTurn(dm, bartek.user.id, 'activity');
    const pub = channel('public', [bartek.user.id]);
    const inChannel = await chatTurn(pub, bartek.user.id, 'hey');
    await Promise.all([inDm.done, inChannel.done]);
    await t.bus.idle();
    type Res = { summaries: AgentRunWorkSummary[] };
    const ids = `${inDm.runId},${inChannel.runId},${crypto.randomUUID()}`;
    const mine = await api<Res>('GET', `/api/agents/runs/summaries?ids=${ids}`, bartek.token);
    expect(mine.status).toBe(200);
    const dmSummary = mine.body.summaries.find((s) => s.runId === inDm.runId)!;
    // Read ×2, Edit, npm test, guard: the final reply is not a step
    expect(dmSummary).toMatchObject({ status: 'succeeded', steps: 5, errors: 2, current: null, single: null });
    expect(dmSummary.tools.map((x) => [x.key, x.count])).toEqual([
      ['files', 3],
      ['tests', 1],
    ]);
    expect(mine.body.summaries.find((s) => s.runId === inChannel.runId)).toMatchObject({ steps: 0, tools: [] });
    // a reader of the public channel sees that the agent worked (and for how long), not its steps;
    // the DM's run does not exist for them
    const reader = (await api<Res>('GET', `/api/agents/runs/summaries?ids=${ids}`, cezary.token)).body.summaries;
    expect(reader.map((s) => s.runId)).toEqual([inChannel.runId]);
    expect(reader[0]).toMatchObject({ private: true, steps: 0, errors: 0, tools: [], current: null, single: null, status: 'succeeded' });
    // the admin sees the status of both (d1), the steps of neither
    const admin = (await api<Res>('GET', `/api/agents/runs/summaries?ids=${ids}`, ala.token)).body.summaries;
    expect(admin.map((s) => s.runId).sort()).toEqual([inDm.runId, inChannel.runId].sort());
    expect(admin.every((s) => s.private === true && s.steps === 0 && s.tools.length === 0)).toBe(true);
    expect((await api('GET', '/api/agents/runs/summaries?ids=not-uuid', bartek.token)).status).toBe(400);
  });
});
