import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunDetails, AuthTokenResponse, Channel, ChatService, Id, RunShare, RunSharesResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { runAccessLevelWith, type RunAccessTarget } from '../access.ts';

/**
 * PLQ-615 (PLQ-604 a2, D66): "Share" a run with a person or a channel. A person share gives that
 * person the run's content; a channel share gives it to the channel's current readers; a DM run
 * is never shared (D11). Only the person who started the run (or its executor) shares and
 * unshares, both audited; a revoked share takes the content back.
 */

describe('run access level with a share (pure)', () => {
  const run: RunAccessTarget = { id: crypto.randomUUID(), orgId: 'o', actingUserId: 'me', context: { channelId: 'dm' } };
  it('a share never opens a DM run to a non-member (D11)', async () => {
    const deps = { checkChannel: async () => ({ canRead: false, direct: true }), shared: async () => true };
    expect(await runAccessLevelWith(run, { userId: 'other', role: 'member' }, deps)).toBe('none');
  });
  it('a share opens a channel run', async () => {
    const deps = { checkChannel: async () => ({ canRead: false, direct: false }), shared: async () => true };
    expect(await runAccessLevelWith({ ...run, context: { channelId: 'ch' } }, { userId: 'other', role: 'member' }, deps)).toBe('content');
  });
});

let t: TestApp;
let pluginsDir: string;
/** ala: org owner (admin) · bartek: starts the runs · cezary: reads the public channel · dorota: owns the agent · eryk: another member */
let ala: AuthTokenResponse;
let bartek: AuthTokenResponse;
let cezary: AuthTokenResponse;
let dorota: AuthTokenResponse;
let eryk: AuthTokenResponse;
let agentId: Id;
let orgId: Id;

const channels = new Map<string, { kind: Channel['kind']; members: string[]; name: string }>();
const fakeChat = {
  getChannel: async (id: string) => {
    const c = channels.get(id);
    return c ? { id, orgId, kind: c.kind, name: c.name } : null;
  },
  canRead: async (userId: string, id: string) => {
    const c = channels.get(id);
    return Boolean(c && (c.kind === 'public' || c.members.includes(userId)));
  },
  canWrite: async (userId: string, id: string) => Boolean(channels.get(id)?.members.includes(userId)),
  getChannelUserIds: async (id: string) => channels.get(id)?.members ?? [],
  postMessage: async (input: { channelId: string }) => ({ id: crypto.randomUUID(), channelId: input.channelId, threadId: null }),
  getMessage: async () => null,
} as unknown as ChatService;

function channel(kind: Channel['kind'], members: string[], name = `ch-${channels.size}`): string {
  const id = crypto.randomUUID();
  channels.set(id, { kind, members, name });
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

const share = (runId: Id, token: string, body: unknown) => api<{ share: RunShare }>('POST', `/api/agents/runs/${runId}/shares`, token, body);
const unshare = (runId: Id, token: string, shareId: Id) => api('DELETE', `/api/agents/runs/${runId}/shares/${shareId}`, token);
const detail = (runId: Id, token: string) => api<{ run: AgentRunDetails; events: unknown[] }>('GET', `/api/agents/runs/${runId}`, token);
/** does the user read the run's content, everywhere the rule is asked */
async function reads(runId: Id, who: AuthTokenResponse): Promise<boolean> {
  const activity = (await api('GET', `/api/agents/runs/${runId}/activity`, who.token)).status === 200;
  const page = await detail(runId, who.token);
  const topic = await t.bus.authorizeTopic(who.user.id, `agent.run:${runId}`);
  const service = await agents().canReadRun(who.user.id, runId);
  const pageContent = page.status === 200 && page.body.run.privateView === undefined && page.body.run.prompt === 'the secret prompt';
  expect(new Set([activity, pageContent, topic, service]).size, 'every check agrees').toBe(1);
  return activity;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.services.provide('chat', fakeChat);
  ala = await t.login('ala@shares.test', 'Ala');
  bartek = await t.login('bartek@shares.test', 'Bartek');
  cezary = await t.login('cezary@shares.test', 'Cezary');
  dorota = await t.login('dorota@shares.test', 'Dorota');
  eryk = await t.login('eryk@shares.test', 'Eryk');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  agentId = (await api<{ agent: { id: Id } }>('POST', '/api/agents', dorota.token, { name: 'Shared worker', permissions: 'full' })).body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  fakeState().connected = true;
});

describe('share with a person', () => {
  it('gives that person the content (page, lists, live topic, other modules) until it is revoked; both audited', async () => {
    const runId = await run({ trigger: 'manual' });
    expect(await reads(runId, eryk)).toBe(false);
    expect((await detail(runId, eryk.token)).status).toBe(404);

    const made = await share(runId, bartek.token, { userId: eryk.user.id });
    expect(made.status).toBe(200);
    expect(made.body.share).toMatchObject({ runId, userId: eryk.user.id, channelId: null, name: 'Eryk', sharedBy: bartek.user.id });
    expect(await reads(runId, eryk)).toBe(true);
    const row = (await api<{ runs: AgentRunDetails[] }>('GET', '/api/agents/runs', eryk.token)).body.runs.find((r) => r.id === runId);
    expect(row).toMatchObject({ prompt: 'the secret prompt' });
    expect(row?.privateView).toBeUndefined();
    // a share is for that one person: the admin and others still do not read it
    expect(await reads(runId, ala)).toBe(false);
    expect(await reads(runId, cezary)).toBe(false);

    // the same share again is the same share
    const again = await share(runId, bartek.token, { userId: eryk.user.id });
    expect(again.body.share.id).toBe(made.body.share.id);

    // eryk sees who the run is shared with, but cannot share or unshare it
    const list = await api<RunSharesResponse>('GET', `/api/agents/runs/${runId}/shares`, eryk.token);
    expect(list.body).toMatchObject({ canShare: false, blocked: null, channel: null });
    expect(list.body.shares.map((s) => s.id)).toEqual([made.body.share.id]);
    expect((await share(runId, eryk.token, { userId: cezary.user.id })).status).toBe(403);
    expect((await unshare(runId, eryk.token, made.body.share.id)).status).toBe(403);

    expect((await unshare(runId, bartek.token, made.body.share.id)).status).toBe(200);
    expect(await reads(runId, eryk)).toBe(false);
    expect((await detail(runId, eryk.token)).status).toBe(404);
    expect((await unshare(runId, bartek.token, made.body.share.id)).status).toBe(404);

    const audit = await t.db<{ action: string; actorId: Id; data: { userId?: Id } }[]>`
      SELECT action, actor_id, data FROM audit_log WHERE target = ${runId} AND action LIKE 'agent.run.%shared' ORDER BY created_at`;
    expect(audit.map((a) => [a.action, a.actorId, a.data.userId])).toEqual([
      ['agent.run.shared', bartek.user.id, eryk.user.id],
      ['agent.run.unshared', bartek.user.id, eryk.user.id],
    ]);
  });

  it('only the person who started the run or its executor shares; others who see it get 404 or 403', async () => {
    const runId = await run({ trigger: 'manual' }, { executorUserId: cezary.user.id });
    // the admin and the agent owner see usage, not content: the share routes are content routes
    for (const who of [ala, dorota]) {
      expect((await api('GET', `/api/agents/runs/${runId}/shares`, who.token)).status).toBe(404);
      expect((await share(runId, who.token, { userId: eryk.user.id })).status).toBe(404);
    }
    const byExecutor = await share(runId, cezary.token, { userId: eryk.user.id });
    expect(byExecutor.status).toBe(200);
    expect(await reads(runId, eryk)).toBe(true);
    // the person who started it takes back what the executor shared
    expect((await unshare(runId, bartek.token, byExecutor.body.share.id)).status).toBe(200);
    expect(await reads(runId, eryk)).toBe(false);
  });

  it('refuses a person outside the org, a participant, and a malformed body', async () => {
    const runId = await run({ trigger: 'manual' });
    expect((await share(runId, bartek.token, { userId: crypto.randomUUID() })).status).toBe(404);
    expect((await share(runId, bartek.token, { userId: bartek.user.id })).status).toBe(400);
    expect((await share(runId, bartek.token, { userId: eryk.user.id, channelId: crypto.randomUUID() })).status).toBe(400);
    expect((await share(runId, bartek.token, {})).status).toBe(400);
  });
});

describe('share with a channel', () => {
  it("gives the run's content to the channel's current readers, and takes it back when they leave or it is revoked", async () => {
    const pub = channel('public', [bartek.user.id, cezary.user.id], 'general');
    const runId = await run({ channelId: pub });
    // a reader of the run's channel sees that it ran, not its content (b1)
    expect((await detail(runId, cezary.token)).body.run.privateView).toBe('status');

    const shares = await api<RunSharesResponse>('GET', `/api/agents/runs/${runId}/shares`, bartek.token);
    expect(shares.body).toMatchObject({ canShare: true, blocked: null, channel: { id: pub, name: 'general' }, shares: [] });

    const priv = channel('private', [bartek.user.id, dorota.user.id], 'design');
    const made = await share(runId, bartek.token, { channelId: priv });
    expect(made.body.share).toMatchObject({ channelId: priv, userId: null, name: 'design' });
    expect(await reads(runId, dorota)).toBe(true);
    expect(await reads(runId, eryk)).toBe(false);
    expect(await reads(runId, cezary)).toBe(false);

    // "current readers": dorota leaves the channel and no longer reads the run
    channels.get(priv)!.members = [bartek.user.id];
    expect(await reads(runId, dorota)).toBe(false);
    channels.get(priv)!.members = [bartek.user.id, dorota.user.id];

    // "With this channel": the readers of the channel the run answered in
    const own = await share(runId, bartek.token, { channelId: pub });
    expect(await reads(runId, cezary)).toBe(true);
    expect(await reads(runId, eryk)).toBe(true);

    expect((await unshare(runId, bartek.token, own.body.share.id)).status).toBe(200);
    expect((await unshare(runId, bartek.token, made.body.share.id)).status).toBe(200);
    expect(await reads(runId, cezary)).toBe(false);
    expect(await reads(runId, dorota)).toBe(false);
    expect((await detail(runId, cezary.token)).body.run.privateView).toBe('status');
  });

  it('refuses a channel the sharer does not read or that does not exist', async () => {
    const runId = await run({ trigger: 'manual' });
    const closed = channel('private', [eryk.user.id]);
    expect((await share(runId, bartek.token, { channelId: closed })).status).toBe(404);
    expect((await share(runId, bartek.token, { channelId: crypto.randomUUID() })).status).toBe(404);
  });
});

describe('a DM run (D11)', () => {
  it('is never shared: the routes refuse, and a share row grants nothing', async () => {
    const dm = channel('dm', [bartek.user.id, cezary.user.id]);
    const runId = await run({ channelId: dm });
    const shares = await api<RunSharesResponse>('GET', `/api/agents/runs/${runId}/shares`, bartek.token);
    expect(shares.body).toMatchObject({ canShare: false, blocked: 'direct', channel: null });
    expect((await share(runId, bartek.token, { userId: eryk.user.id })).status).toBe(400);
    const pub = channel('public', [bartek.user.id]);
    expect((await share(runId, bartek.token, { channelId: pub })).status).toBe(400);

    // even a row written behind the routes' back opens nothing
    await t.db`INSERT INTO agent_run_shares (org_id, run_id, shared_with_user_id, shared_by) VALUES (${orgId}, ${runId}, ${eryk.user.id}, ${bartek.user.id})`;
    expect(await reads(runId, eryk)).toBe(false);
    expect(await reads(runId, cezary)).toBe(true);
  });
});
