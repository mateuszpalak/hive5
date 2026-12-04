import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentApproval, AuthTokenResponse, Channel, ChatService, Id, WsServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { redactApproval } from '../approvals.ts';

/**
 * PLQ-616 (D66): a tool approval carries the call's input (the command, the file content), which
 * is run content. The events with the input go to the run's participants only; the people who may
 * decide it (admins, D5 / D17 unchanged) and the readers of the conversation get the same event
 * without the input and the detail; nobody else in the org hears about it. Admins list approvals
 * of other people's runs (`?all=1`) without the input, and "Always allow" options stay with the deciders.
 */

let t: TestApp;
let pluginsDir: string;
/** ala: org owner (admin) · bartek: starts the runs · cezary: reads the channel · eryk: another member */
let ala: AuthTokenResponse;
let bartek: AuthTokenResponse;
let cezary: AuthTokenResponse;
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

/** every WebSocket frame of an approval event, per user */
const frames: { userId: Id; type: string; approval: AgentApproval }[] = [];

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

type Handle = { runId: Id; done: Promise<{ status: string; result: string | null }> };

async function ask(context: Record<string, unknown>): Promise<{ handle: Handle; approval: AgentApproval }> {
  const handle = (await t.services.agents.runAgent(agentId, { prompt: 'approve', actingUserId: bartek.user.id, context })) as unknown as Handle;
  const { approval } = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === handle.runId);
  await t.bus.idle();
  return { handle, approval };
}

const framesOf = (approvalId: Id, type: string) => frames.filter((f) => f.type === type && f.approval.id === approvalId);
const receivers = (approvalId: Id, type: string, withInput: boolean) =>
  framesOf(approvalId, type)
    .filter((f) => (f.approval.input !== null) === withInput)
    .map((f) => f.userId)
    .sort();

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.services.provide('chat', fakeChat);
  ala = await t.login('ala@approval-audience.test', 'Ala');
  bartek = await t.login('bartek@approval-audience.test', 'Bartek');
  cezary = await t.login('cezary@approval-audience.test', 'Cezary');
  eryk = await t.login('eryk@approval-audience.test', 'Eryk');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  expect(await t.identity.getOrgRole(ala.user.id, orgId)).toBe('owner');
  expect(await t.identity.getOrgRole(eryk.user.id, orgId)).toBe('member');
  agentId = (await api<{ agent: { id: Id } }>('POST', '/api/agents', bartek.token, { name: 'Careful worker' })).body.agent.id;
  t.bus.setTransport({
    sendToUsers(userIds, message: WsServerMessage) {
      if (message.t !== 'event' || !message.type.startsWith('agent.approval.')) return;
      const { approval } = message.payload as { approval: AgentApproval };
      for (const userId of userIds) frames.push({ userId, type: message.type, approval });
    },
    sendToTopic() {},
  });
});

afterAll(async () => {
  t?.bus.setTransport(null);
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  fakeState().connected = true;
});

describe('approval events (PLQ-616)', () => {
  it('a channel run: the input to the participant; admins and channel readers get it without the input; nobody else', async () => {
    const ch = channel('public', [bartek.user.id, cezary.user.id]);
    const { handle, approval } = await ask({ channelId: ch });

    expect(receivers(approval.id, 'agent.approval.requested', true)).toEqual([bartek.user.id]);
    expect(receivers(approval.id, 'agent.approval.requested', false)).toEqual([ala.user.id, cezary.user.id].sort());
    const redacted = framesOf(approval.id, 'agent.approval.requested').find((f) => f.userId === ala.user.id)!.approval;
    expect(redacted).toMatchObject({ id: approval.id, tool: 'Bash', title: 'Run command: ls', input: null, detail: '', risk: { level: 'low' } });
    // eryk is in the org, but neither takes part, may decide, nor reads the channel
    expect(framesOf(approval.id, 'agent.approval.requested').some((f) => f.userId === eryk.user.id)).toBe(false);

    // the admin still decides (D5, D17 unchanged); the answer carries no input
    const decided = await api<{ approval: AgentApproval }>('POST', `/api/agents/approvals/${approval.id}`, ala.token, { decision: 'approve' });
    expect(decided.status).toBe(200);
    expect(decided.body.approval).toMatchObject({ status: 'approved', decidedBy: ala.user.id, input: null, detail: '' });
    expect((await handle.done).result).toBe('approved');
    await t.bus.idle();
    expect(receivers(approval.id, 'agent.approval.decided', true)).toEqual([bartek.user.id]);
    expect(receivers(approval.id, 'agent.approval.decided', false)).toEqual([ala.user.id, cezary.user.id].sort());
  });

  it('a run outside chat: the participant and the deciders only', async () => {
    const { handle, approval } = await ask({ trigger: 'manual' });
    expect(receivers(approval.id, 'agent.approval.requested', true)).toEqual([bartek.user.id]);
    expect(receivers(approval.id, 'agent.approval.requested', false)).toEqual([ala.user.id]);
    expect((await api('POST', `/api/agents/approvals/${approval.id}`, bartek.token, { decision: 'reject', lesson: false })).status).toBe(200);
    expect((await handle.done).result).toBe('rejected');
  });

  it('a group DM: its members get the event; the admin gets it without the input', async () => {
    const dm = channel('group_dm', [bartek.user.id, eryk.user.id]);
    const { handle, approval } = await ask({ channelId: dm });
    expect(receivers(approval.id, 'agent.approval.requested', true)).toEqual([bartek.user.id]);
    expect(receivers(approval.id, 'agent.approval.requested', false)).toEqual([ala.user.id, eryk.user.id].sort());
    expect(framesOf(approval.id, 'agent.approval.requested').some((f) => f.userId === cezary.user.id)).toBe(false);

    // the card in the DM: its members read the run, so they see the input (D11); the admin does not
    const card = async (token: string) => (await api<{ approvals: AgentApproval[] }>('GET', `/api/agents/approvals/channel/${dm}`, token)).body.approvals.find((a) => a.id === approval.id);
    expect((await card(eryk.token))?.input).toEqual({ command: 'ls' });
    expect((await card(bartek.token))?.input).toEqual({ command: 'ls' });
    expect((await api('GET', `/api/agents/approvals/channel/${dm}`, ala.token)).status).toBe(404);
    expect((await api('POST', `/api/agents/approvals/${approval.id}`, bartek.token, { decision: 'approve' })).status).toBe(200);
    expect((await handle.done).result).toBe('approved');
  });
});

describe('approval routes (PLQ-616)', () => {
  it('`?all=1`: the admin lists other people’s approvals without the input; the participant keeps it', async () => {
    const ch = channel('public', [bartek.user.id, cezary.user.id]);
    const { handle, approval } = await ask({ channelId: ch });

    type List = { approvals: AgentApproval[] };
    const asAdmin = (await api<List>('GET', '/api/agents/approvals?all=1', ala.token)).body.approvals.find((a) => a.id === approval.id);
    expect(asAdmin).toMatchObject({ id: approval.id, tool: 'Bash', title: 'Run command: ls', input: null, detail: '', risk: { level: 'low' } });
    const own = (await api<List>('GET', '/api/agents/approvals', bartek.token)).body.approvals.find((a) => a.id === approval.id);
    expect(own?.input).toEqual({ command: 'ls' });
    // a member who is not an admin: `all=1` changes nothing, only their own approvals
    expect((await api<List>('GET', '/api/agents/approvals?all=1', eryk.token)).body.approvals.some((a) => a.id === approval.id)).toBe(false);

    // the channel card: readers and the admin see it without the input, the participant with it
    const card = async (token: string) => (await api<List>('GET', `/api/agents/approvals/channel/${ch}`, token)).body.approvals.find((a) => a.id === approval.id);
    expect((await card(bartek.token))?.input).toEqual({ command: 'ls' });
    expect(await card(cezary.token)).toMatchObject({ input: null, detail: '' });
    expect(await card(ala.token)).toMatchObject({ input: null, detail: '' });

    // "Always allow" options name the command: only for the people who may decide (unchanged, PLQ-428)
    expect((await api('GET', `/api/agents/approvals/${approval.id}/rule-options`, bartek.token)).status).toBe(200);
    expect((await api('GET', `/api/agents/approvals/${approval.id}/rule-options`, ala.token)).status).toBe(200);
    expect((await api('GET', `/api/agents/approvals/${approval.id}/rule-options`, cezary.token)).status).toBe(403);
    expect((await api('GET', `/api/agents/approvals/${approval.id}/rule-options`, eryk.token)).status).toBe(403);

    expect((await api('POST', `/api/agents/approvals/${approval.id}`, bartek.token, { decision: 'approve' })).status).toBe(200);
    expect((await handle.done).result).toBe('approved');
  });

  it('redactApproval keeps what deciding needs, drops the input and the detail', () => {
    const a = {
      id: 'a',
      runId: 'r',
      agentId: 'g',
      orgId: 'o',
      actingUserId: 'u',
      kind: 'tool',
      title: 'Run command: rm -rf build',
      detail: 'secret detail',
      tool: 'Bash',
      input: { command: 'rm -rf build' },
      status: 'pending',
      decidedBy: null,
      comment: null,
      createdAt: '2026-12-04T00:00:00Z',
      decidedAt: null,
    } satisfies AgentApproval;
    const r: AgentApproval = redactApproval<AgentApproval>(a);
    expect(r).toMatchObject({ id: 'a', tool: 'Bash', title: 'Run command: rm -rf build', input: null, detail: '' });
    // the risk chips are computed from the input before it is dropped
    expect(r.risk?.traits).toContain('irreversible');
  });
});
