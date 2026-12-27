import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  limitPauseWindow,
  windowShareUsed,
  type AgentChainSettings,
  type AgentRunDetails,
  type AuthTokenResponse,
  type Channel,
  type ChainBrake,
  type ChatService,
  type Id,
  type LimitPause,
  type Message,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { installFakeDevices } from '../../../../test/fake-device.ts';
import { activityFromEvents } from '../activity.ts';
import { limitResumePrompt } from '../runner.ts';
import { agentsSettings } from '../settings.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

describe('limit guard (pure)', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  const w = (id: string, usedPercent: number | null, resetsAt: string | null = '2026-11-28T14:00:00Z') => ({ id, label: id, usedPercent, resetsAt });

  it('finds the 5 h / weekly window at or above 95 % that has not reset yet (the fuller first)', () => {
    expect(limitPauseWindow({ windows: [w('five_hour', 94.9)] }, 95, now)).toBeNull();
    expect(limitPauseWindow({ windows: [w('five_hour', 95)] }, 95, now)).toMatchObject({ id: 'five_hour', usedPercent: 95 });
    expect(limitPauseWindow({ windows: [w('five_hour', 96), w('seven_day', 99, '2026-12-01T00:00:00Z')] }, 95, now)).toMatchObject({ id: 'seven_day' });
    expect(limitPauseWindow({ windows: [w('five_hour', 99, '2026-11-28T11:00:00Z')] }, 95, now)).toBeNull();
    expect(limitPauseWindow({ windows: [w('seven_day_opus', 99)] }, 95, now)).toBeNull();
    expect(limitPauseWindow(null)).toBeNull();
  });

  it('measures the share of a window used between two readings, across a reset', () => {
    expect(windowShareUsed({ usedPercent: 10, resetsAt: '2026-11-28T14:00:00Z' }, { usedPercent: 27, resetsAt: '2026-11-28T14:00:00Z' })).toBe(17);
    expect(windowShareUsed({ usedPercent: 90, resetsAt: '2026-11-28T14:00:00Z' }, { usedPercent: 5, resetsAt: '2026-11-28T19:00:00Z' })).toBe(15);
    expect(windowShareUsed({ usedPercent: 40, resetsAt: null }, { usedPercent: 30, resetsAt: null })).toBe(0);
  });

  it('counts the steps before and after a pause even when the continued session reuses tool ids', () => {
    const step = (seq: number, id: string) => [
      { seq, data: { type: 'tool_use' as const, id, name: 'Read', input: { file_path: `/w/f${seq}.ts` } } },
      { seq: seq + 1, data: { type: 'tool_result' as const, id, output: 'ok', isError: false } },
    ];
    const rows = activityFromEvents('r', [...step(0, 's0'), ...step(2, 's1'), { seq: 4, data: { type: 'status' as const, status: 'blocked' as const } }, ...step(5, 's0'), ...step(7, 's1')]);
    expect(rows.filter((x) => x.verb === 'read')).toHaveLength(4);
  });
});

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse;
let bartek: AuthTokenResponse;
let orgId = '';
let agentId: Id;
let helperId: Id;
let codexAgentId: Id;

const channels = new Map<string, Channel & { members: string[] }>();
const messages = new Map<string, Message>();
const fakeChat = {
  getMessage: async (id: string) => messages.get(id) ?? null,
  getChannel: async (id: string) => channels.get(id) ?? null,
  canRead: async (userId: string, id: string) => {
    const c = channels.get(id);
    return Boolean(c && (c.kind === 'public' || c.members.includes(userId)));
  },
  canWrite: async (userId: string, id: string) => fakeChat.canRead(userId, id),
  postMessage: async (input: { channelId: string; threadId?: string | null }) => ({ id: crypto.randomUUID(), channelId: input.channelId, threadId: input.threadId ?? null }),
  getChannelUserIds: async (id: string) => channels.get(id)?.members ?? [],
} as unknown as ChatService;

function channel(members: string[], name = 'general'): Channel & { members: string[] } {
  const c = {
    id: crypto.randomUUID(),
    orgId,
    kind: 'public',
    name,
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
const agentsSvc = () =>
  t.services.agents as unknown as {
    runAgent(id: string, o: unknown): Promise<Handle>;
    checkChain(input: { orgId: Id; channelId: Id; chainId: Id; payerId: Id; triggerMessageId: Id; agentIds: Id[] }): Promise<{ allowed: boolean }>;
  };

async function chatTurn(ch: Channel, authorId: string, body: string, extra: Record<string, unknown> = {}): Promise<Handle> {
  const m = {
    id: crypto.randomUUID(),
    channelId: ch.id,
    threadId: null,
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
  return agentsSvc().runAgent((extra['agentId'] as Id) ?? agentId, { prompt: body, actingUserId: authorId, context: { channelId: ch.id, chatMessageId: m.id, transcript: body, ...extra } });
}

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timeout');
}

const runOf = async (runId: string) => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, ala.token)).body.run;
const limitsAt = (usedPercent: number, resetsInMs = 3_600_000) => ({
  provider: 'claude',
  windows: [{ id: 'five_hour', label: 'Session (5 hours)', usedPercent, resetsAt: new Date(Date.now() + resetsInMs).toISOString() }],
  fetchedAt: new Date().toISOString(),
  stale: false,
});
const setLimits = (userId: Id, usedPercent: number, resetsInMs?: number) => t.services.get('providers').recordLimits(userId, 'claude', limitsAt(usedPercent, resetsInMs));
const setCodexLimits = (userId: Id, usedPercent: number) => t.services.get('providers').recordLimits(userId, 'codex', { ...limitsAt(usedPercent), provider: 'codex' });
const pausesIn = async (ch: Channel) => (await api<{ pauses: LimitPause[] }>('GET', `/api/agents/limit-pauses/channel/${ch.id}`, ala.token)).body.pauses;

beforeAll(async () => {
  pluginsDir = await writeFakePlugins({ withoutPlanMode: ['codex'] });
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_LIMIT_PAUSE_SWEEP_MS: '150' } });
  installFakeDevices(t);
  t.services.provide('chat', fakeChat);
  t.bus.on('notification', ({ notification }) => void notices.push(notification));
  ala = await t.login('ala@limits.test', 'Ala');
  bartek = await t.login('bartek@limits.test', 'Bartek');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  agentId = (await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Worker', permissions: 'full' })).body.agent.id;
  helperId = (await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Helper', permissions: 'full' })).body.agent.id;
  codexAgentId = (await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Coder', permissions: 'full', provider: 'codex', model: 'sonnet' })).body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

const notices: { kind: string; body?: string; link?: string }[] = [];

beforeEach(async () => {
  notices.length = 0;
  fakeState().connected = true;
  fakeState().sessions.length = 0;
  fakeState().prompts.length = 0;
  await setLimits(ala.user.id, 40);
});

describe('F7: a long run pauses at 95 % of the payer limit', () => {
  it('stops between steps, waits blocked with a card, and "Continue now" resumes the same session', async () => {
    const ch = channel([ala.user.id, bartek.user.id]);
    await setLimits(ala.user.id, 96);
    const run = await chatTurn(ch, ala.user.id, 'long');
    const [pause] = await waitFor(async () => {
      const p = await pausesIn(ch);
      return p.length ? p : null;
    });
    expect(pause).toMatchObject({ runId: run.runId, status: 'pending', usedPercent: 96, windowId: 'five_hour', payerId: ala.user.id, agentName: 'Worker' });
    expect(pause!.chat).toMatchObject({ channelId: ch.id });
    expect((await runOf(run.runId)).status).toBe('blocked');
    const firstSession = fakeState().sessions.length;
    expect(firstSession).toBe(1);
    await expect(
      (t.services.agents as unknown as { steerRun(id: string, text: string, a: { id: string; name: string }): Promise<void> }).steerRun(run.runId, 'and this too', { id: ala.user.id, name: 'Ala' }),
    ).rejects.toMatchObject({ code: 'run_paused' });
    await waitFor(async () => notices.some((n) => n.kind === 'approval' && n.link === `/chat/${ch.id}?limitPause=${pause!.id}`));

    expect((await api('POST', `/api/agents/limit-pauses/${pause!.id}/decide`, bartek.token, { action: 'continue' })).status).toBe(403);

    const decided = await api<{ pause: LimitPause }>('POST', `/api/agents/limit-pauses/${pause!.id}/decide`, ala.token, { action: 'continue' });
    expect(decided.status).toBe(200);
    expect(decided.body.pause.status).toBe('continued');
    const done = await run.done;
    expect(done.status).toBe('succeeded');
    expect(fakeState().sessions).toHaveLength(2);
    expect(fakeState().sessions[1]!.resumeSessionId).toMatch(/^fake-session-/);
    expect(fakeState().prompts.at(-1)).toBe(limitResumePrompt('claude'));
    expect((await pausesIn(ch)).filter((p) => p.status === 'pending')).toHaveLength(0);
  });

  it.each([
    { provider: 'claude', label: 'Claude', session: 'kept' },
    { provider: 'claude', label: 'Claude', session: 'lost' },
    { provider: 'codex', label: 'Codex', session: 'kept' },
    { provider: 'codex', label: 'Codex', session: 'lost' },
  ])('PLQ-819: a paused $provider run (session $session) names the $label limit in the note, the notification and the resume prompt', async ({ provider, label, session }) => {
    const ch = channel([ala.user.id]);
    const setProviderLimits = provider === 'codex' ? setCodexLimits : setLimits;
    await setProviderLimits(ala.user.id, 96);
    const run = await chatTurn(ch, ala.user.id, 'long', { agentId: provider === 'codex' ? codexAgentId : agentId });
    const pause = await waitFor(async () => (await pausesIn(ch))[0]);
    const notice = await waitFor(async () => notices.find((n) => n.link?.endsWith(`limitPause=${pause.id}`)));
    expect(notice.body).toContain(`Your limit for ${label} (Session (5 hours)) is almost used up.`);
    const events = await t.db<{ data: { text?: string } }[]>`SELECT data FROM agent_run_events WHERE run_id = ${run.runId} ORDER BY seq`;
    expect(events.map((e) => e.data.text ?? '')).toContain(`The ${label} limit (Session (5 hours)) reached 96%; pausing the work after the finished step.`);

    if (session === 'lost') await t.db`UPDATE agent_runs SET provider_session_id = NULL WHERE id = ${run.runId}`;
    expect((await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'continue' })).status).toBe(200);
    expect((await run.done).status).toBe('succeeded');
    const resumed = fakeState().prompts.at(-1)!;
    if (session === 'kept') {
      expect(resumed).toBe(limitResumePrompt(provider));
      expect(resumed).toContain(`because the ${label} limit of the person`);
    } else {
      expect(resumed).toMatch(/^long\n/);
      expect(resumed).toContain(`paused at 95% of the ${label} limit.`);
    }
    await setProviderLimits(ala.user.id, 10);
  });

  it('"Resume after reset" schedules the continuation for the window reset', async () => {
    const ch = channel([ala.user.id]);
    await setLimits(ala.user.id, 97, 2_000);
    const run = await chatTurn(ch, ala.user.id, 'long');
    const pause = await waitFor(async () => (await pausesIn(ch))[0]);
    const decided = await api<{ pause: LimitPause }>('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'after_reset' });
    expect(decided.body.pause.status).toBe('scheduled');
    expect(new Date(decided.body.pause.resumeAt!).getTime()).toBe(new Date(pause.resetsAt!).getTime() + 60_000);
    await setLimits(ala.user.id, 3);
    expect(agentsSettings.parse(t.config.moduleEnv).limitPauseSweepMs).toBe(150);
    const due = Date.now();
    await t.db`UPDATE agent_run_pauses SET resume_at = now() - interval '1 second' WHERE id = ${pause.id}`;
    expect((await run.done).status).toBe('succeeded');
    expect(Date.now() - due).toBeLessThan(5_000);
    expect((await pausesIn(ch))[0]!.status).toBe('resumed');
  });

  it('"Cancel" ends the paused run; a used-up limit refuses "Continue now"', async () => {
    const ch = channel([ala.user.id]);
    await setLimits(ala.user.id, 98);
    const run = await chatTurn(ch, ala.user.id, 'long');
    const pause = await waitFor(async () => (await pausesIn(ch))[0]);
    await setLimits(ala.user.id, 100);
    const refused = await api<{ message: string }>('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'continue' });
    expect(refused.status).toBe(409);
    expect((await pausesIn(ch))[0]!.status).toBe('pending');
    const cancelled = await api<{ pause: LimitPause }>('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action: 'cancel' });
    expect(cancelled.body.pause.status).toBe('cancelled');
    expect((await run.done).status).toBe('cancelled');
  });

  it('PLQ-894: an admin who does not pay cancels a pause of another person, but does not resume it', async () => {
    const ch = channel([ala.user.id, bartek.user.id]);
    await setLimits(bartek.user.id, 96);
    const run = await chatTurn(ch, bartek.user.id, 'long');
    const pause = await waitFor(async () => (await pausesIn(ch))[0]);
    expect(pause.payerId).toBe(bartek.user.id);
    const decide = (action: string) => api<{ error?: { key: string }; pause?: LimitPause }>('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ala.token, { action });
    for (const action of ['continue', 'after_reset']) {
      const refused = await decide(action);
      expect([refused.status, refused.body.error?.key]).toEqual([403, 'onlyPayerContinues']);
    }
    expect((await pausesIn(ch))[0]!.status).toBe('pending');
    expect((await decide('cancel')).body.pause?.status).toBe('cancelled');
    expect((await run.done).status).toBe('cancelled');
    await setLimits(bartek.user.id, 10);
  });

  it('PLQ-894: an admin who does not pay stops a chain, but does not continue it', async () => {
    const ch = channel([ala.user.id, bartek.user.id]);
    await api('PUT', '/api/agents/chain-settings', ala.token, { org: { maxRuns: 1, maxFiveHourPercent: 50 } });
    const check = (chainId: Id) => agentsSvc().checkChain({ orgId, channelId: ch.id, chainId, payerId: bartek.user.id, triggerMessageId: crypto.randomUUID(), agentIds: [helperId] });
    const chainId = crypto.randomUUID();
    expect((await check(chainId)).allowed).toBe(true);
    expect((await check(chainId)).allowed).toBe(false);
    const [brake] = (await api<{ brakes: ChainBrake[] }>('GET', `/api/agents/chain-brakes/channel/${ch.id}`, ala.token)).body.brakes;
    const decide = (action: string) => api<{ error?: { key: string }; brake?: ChainBrake }>('POST', `/api/agents/chain-brakes/${brake!.id}/decide`, ala.token, { action });
    const refused = await decide('continue');
    expect([refused.status, refused.body.error?.key]).toEqual([403, 'onlyPayerContinues']);
    expect((await decide('stop')).body.brake?.status).toBe('stopped');
  });

  it('a run under 95 % is not paused', async () => {
    const ch = channel([ala.user.id]);
    await setLimits(ala.user.id, 80);
    const run = await chatTurn(ch, ala.user.id, 'long');
    expect((await run.done).status).toBe('succeeded');
    expect(await pausesIn(ch)).toHaveLength(0);
  });
});

describe('F12: autonomy brake of agent ↔ agent chains', () => {
  const agentStep = async (ch: Channel, chainId: Id, by: Id = agentId, target: Id = helperId) => {
    const h = await chatTurn(ch, ala.user.id, 'step', { agentId: target, chainId, provenance: { kind: 'agent', actorId: by } });
    await h.done;
    return h;
  };

  it('stops after N agent runs with a card, "Continue (+N)" grants N more and restarts the waiting runs', async () => {
    const ch = channel([ala.user.id, bartek.user.id]);
    expect((await api('PUT', '/api/agents/chain-settings', bartek.token, { org: { maxRuns: 2, maxFiveHourPercent: 50 } })).status).toBe(403);
    const saved = await api<{ settings: AgentChainSettings }>('PUT', '/api/agents/chain-settings', ala.token, { org: { maxRuns: 2, maxFiveHourPercent: 50 } });
    expect(saved.body.settings).toMatchObject({ org: { maxRuns: 2, maxFiveHourPercent: 50 }, orgIsDefault: false });

    const chainId = crypto.randomUUID();
    const continued: unknown[] = [];
    t.bus.on('agent.chain.continued', (e) => void continued.push(e));
    const trigger = crypto.randomUUID();
    const check = () => agentsSvc().checkChain({ orgId, channelId: ch.id, chainId, payerId: ala.user.id, triggerMessageId: trigger, agentIds: [helperId] });

    expect((await check()).allowed).toBe(true);
    await agentStep(ch, chainId);
    expect((await check()).allowed).toBe(true);
    await agentStep(ch, chainId, helperId, agentId);
    expect((await check()).allowed).toBe(false);
    const [brake] = (await api<{ brakes: ChainBrake[] }>('GET', `/api/agents/chain-brakes/channel/${ch.id}`, ala.token)).body.brakes;
    expect(brake).toMatchObject({ status: 'pending', reason: 'runs', runCount: 2, allowedRuns: 2, grant: 2, pendingAgentIds: [helperId], pendingAgentNames: ['Helper'], payerId: ala.user.id });
    expect(brake!.steps.map((s) => `${s.calledBy.name}→${s.agentName}`)).toEqual(['Worker→Helper', 'Helper→Worker']);

    expect((await api('POST', `/api/agents/chain-brakes/${brake!.id}/decide`, bartek.token, { action: 'continue' })).status).toBe(403);
    const decided = await api<{ brake: ChainBrake }>('POST', `/api/agents/chain-brakes/${brake!.id}/decide`, ala.token, { action: 'continue' });
    expect(decided.body.brake.status).toBe('continued');
    await t.bus.idle();
    expect(continued).toEqual([expect.objectContaining({ brakeId: brake!.id, channelId: ch.id, triggerMessageId: trigger, agentIds: [helperId] })]);
    expect((await check()).allowed).toBe(true);
    expect((await check()).allowed).toBe(false);
  });

  it('stops when the chain used X % of the payer 5-hour window; "Stop the chain" ends it', async () => {
    const ch = channel([ala.user.id]);
    await api('PUT', '/api/agents/chain-settings', ala.token, { org: { maxRuns: 6, maxFiveHourPercent: 15 } });
    const chainId = crypto.randomUUID();
    const check = () => agentsSvc().checkChain({ orgId, channelId: ch.id, chainId, payerId: ala.user.id, triggerMessageId: crypto.randomUUID(), agentIds: [helperId] });
    await setLimits(ala.user.id, 10);
    expect((await check()).allowed).toBe(true);
    await setLimits(ala.user.id, 26);
    expect((await check()).allowed).toBe(false);
    const [brake] = (await api<{ brakes: ChainBrake[] }>('GET', `/api/agents/chain-brakes/channel/${ch.id}`, ala.token)).body.brakes;
    expect(brake).toMatchObject({ reason: 'percent', percentUsed: 16, allowedPercent: 15 });
    const stopped = await api<{ brake: ChainBrake }>('POST', `/api/agents/chain-brakes/${brake!.id}/decide`, ala.token, { action: 'stop' });
    expect(stopped.body.brake.status).toBe('stopped');
    expect((await check()).allowed).toBe(false);
    expect((await api<{ brakes: ChainBrake[] }>('GET', `/api/agents/chain-brakes/channel/${ch.id}`, ala.token)).body.brakes).toHaveLength(1);
  });

  it('PLQ-440: a Codex agent turn counts the payer Codex 5-hour window, each provider from its own baseline', async () => {
    const ch = channel([ala.user.id]);
    await api('PUT', '/api/agents/chain-settings', ala.token, { org: { maxRuns: 6, maxFiveHourPercent: 15 } });
    const chainId = crypto.randomUUID();
    const check = (agentIds: Id[]) => agentsSvc().checkChain({ orgId, channelId: ch.id, chainId, payerId: ala.user.id, triggerMessageId: crypto.randomUUID(), agentIds });
    await setLimits(ala.user.id, 10);
    await setCodexLimits(ala.user.id, 50);
    expect((await check([codexAgentId])).allowed).toBe(true);
    await setLimits(ala.user.id, 60);
    await setCodexLimits(ala.user.id, 60);
    expect((await check([codexAgentId])).allowed).toBe(true);
    expect((await check([helperId])).allowed).toBe(true);
    await setCodexLimits(ala.user.id, 66);
    expect((await check([helperId, codexAgentId])).allowed).toBe(false);
    const [brake] = (await api<{ brakes: ChainBrake[] }>('GET', `/api/agents/chain-brakes/channel/${ch.id}`, ala.token)).body.brakes;
    expect(brake).toMatchObject({ reason: 'percent', provider: 'codex', percentUsed: 16, allowedPercent: 15, payerFiveHourPercent: 66 });
    const decided = await api<{ brake: ChainBrake }>('POST', `/api/agents/chain-brakes/${brake!.id}/decide`, ala.token, { action: 'continue' });
    expect(decided.status).toBe(200);
    await setCodexLimits(ala.user.id, 75);
    expect((await check([codexAgentId])).allowed).toBe(true);
    await setLimits(ala.user.id, 76);
    expect((await check([helperId])).allowed).toBe(false);
    const brakes = (await api<{ brakes: ChainBrake[] }>('GET', `/api/agents/chain-brakes/channel/${ch.id}`, ala.token)).body.brakes;
    expect(brakes[0]).toMatchObject({ status: 'pending', reason: 'percent', provider: 'claude', percentUsed: 16, allowedPercent: 15 });
  });

  it('a channel override beats the org default; only runs paid by the same payer count', async () => {
    const ch = channel([ala.user.id, bartek.user.id], 'urgent');
    await api('PUT', '/api/agents/chain-settings', ala.token, { org: { maxRuns: 6, maxFiveHourPercent: 15 }, channels: [{ channelId: ch.id, limits: { maxRuns: 1, maxFiveHourPercent: 90 } }] });
    const got = await api<{ settings: AgentChainSettings; effective: { maxRuns: number } }>('GET', `/api/agents/chain-settings?channelId=${ch.id}`, ala.token);
    expect(got.body.settings.channels).toEqual([{ channelId: ch.id, channelName: 'urgent', limits: { maxRuns: 1, maxFiveHourPercent: 90 } }]);
    expect(got.body.effective.maxRuns).toBe(1);

    const chainId = crypto.randomUUID();
    expect((await agentsSvc().checkChain({ orgId, channelId: ch.id, chainId, payerId: ala.user.id, triggerMessageId: crypto.randomUUID(), agentIds: [helperId] })).allowed).toBe(true);
    await agentStep(ch, chainId);
    await setLimits(bartek.user.id, 10);
    expect((await agentsSvc().checkChain({ orgId, channelId: ch.id, chainId, payerId: bartek.user.id, triggerMessageId: crypto.randomUUID(), agentIds: [helperId] })).allowed).toBe(true);
    expect((await agentsSvc().checkChain({ orgId, channelId: ch.id, chainId, payerId: ala.user.id, triggerMessageId: crypto.randomUUID(), agentIds: [helperId] })).allowed).toBe(false);

    const removed = await api<{ settings: AgentChainSettings }>('PUT', '/api/agents/chain-settings', ala.token, { channels: [{ channelId: ch.id, limits: null }] });
    expect(removed.body.settings.channels).toEqual([]);
  });
});
