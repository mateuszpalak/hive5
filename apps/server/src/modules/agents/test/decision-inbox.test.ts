import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FLOW_BUDGET,
  type AgentDecision,
  type AgentDecisionInput,
  type AuthTokenResponse,
  type ChannelSummary,
  type DashboardData,
  type FlowDecisionsResponse,
  type HiveEventMap,
  type Id,
  type InboxResponse,
  type RunDecisionsResponse,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-561 PR 3 (D57, D15, D11): agent decisions in Inbox (one item per flow, never "Needs a
 * decision", unread again on a new decision), who sees them (DM: members only, admins included),
 * "OK, keep it" (idempotent, app session only, 409 after a change), the dashboard counter and the
 * "N decisions to review" notice when a flow ends.
 */

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse; // org owner (admin)
let bartek: AuthTokenResponse; // member
let cezary: AuthTokenResponse; // member
let dorota: AuthTokenResponse; // member, outside the DM
let orgId = '';
let agentId = '';

type Handle = { runId: string; done: Promise<{ status: string }> };
const agents = () =>
  t.services.agents as unknown as {
    runAgent(id: string, o: unknown): Promise<Handle>;
    recordDecision(input: { runId: Id; decision: AgentDecisionInput }): Promise<AgentDecision>;
  };

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const settings = { mode: 'decide_and_report', budget: { ...DEFAULT_FLOW_BUDGET }, planFirstAtStart: false, toolApprovalPolicy: 'wait' } as const;
const decision = (question = 'Which library for dates?'): AgentDecisionInput => ({
  source: 'request_decision',
  question,
  options: [
    { key: 'A', label: 'date-fns', recommended: true },
    { key: 'B', label: 'luxon' },
  ],
  chosenKey: 'A',
  reason: 'Already a dependency; tree-shakeable.',
});

/** a decide-and-report run of `who` in the given conversation (or none) */
async function longRun(who: AuthTokenResponse, channelId: Id | null): Promise<Id> {
  const h = await agents().runAgent(agentId, {
    prompt: 'work long',
    actingUserId: who.user.id,
    ...(channelId ? { context: { channelId } } : {}),
    longFlow: { settings, enabledBy: who.user.id, via: 'app' },
  });
  await h.done;
  return h.runId;
}

const inbox = (token: string, filter = 'all') => api<InboxResponse>('GET', `/api/dashboard/inbox?filter=${filter}`, token);
const flowItem = async (token: string, flowId: Id, filter = 'all') => {
  const res = await inbox(token, filter);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.items.find((i) => i.id === `flow:${flowId}`) ?? null;
};

const changed: HiveEventMap['agent.decision.changed'][] = [];
const notifications: { notification: HiveEventMap['notification']['notification']; users: Id[] }[] = [];

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'chat', 'dashboard'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.bus.on('agent.decision.changed', (p) => void changed.push(p));
  t.bus.on('notification', (p, meta) => {
    const audience = (meta as { audience?: { users?: Id[] } } | undefined)?.audience;
    notifications.push({ notification: p.notification, users: audience?.users ?? [] });
  });
  ala = await t.login('ala@dinbox.test', 'Ala');
  bartek = await t.login('bartek@dinbox.test', 'Bartek');
  cezary = await t.login('cezary@dinbox.test', 'Cezary');
  dorota = await t.login('dorota@dinbox.test', 'Dorota');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  expect(await t.identity.getOrgRole(bartek.user.id, orgId)).toBe('member');
  agentId = (await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Night shift' })).body.agent.id;
  // Inbox is a preview feature: each person switches it on
  for (const u of [ala, bartek, cezary, dorota]) expect((await api('PUT', '/api/me/features/inbox', u.token, { enabled: true })).status).toBe(200);
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  changed.length = 0;
  notifications.length = 0;
  fakeState().connected = true;
});

describe('agent decisions in Inbox', () => {
  it('one item per flow for the person reported to and the DM members; never "Needs a decision"; admins outside the DM see nothing (D11)', async () => {
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/api/chat/dms', bartek.token, { members: [{ kind: 'user', id: cezary.user.id }] })).body.channel;
    const runId = await longRun(bartek, dm.id);
    await agents().recordDecision({ runId, decision: decision() });
    await agents().recordDecision({ runId, decision: decision('Which date format?') });

    const item = await flowItem(bartek.token, runId, 'agent_decisions');
    expect(item).toMatchObject({ kind: 'agent_decision', conversationId: `flow:${runId}`, needsAction: false, unread: true, from: { kind: 'agent', name: 'Night shift' } });
    expect(item!.tags).toEqual(expect.arrayContaining(['agent_decisions', 'agent_activity']));
    expect(item!.title).toContain('2');
    expect(item!.preview).toBe('Which date format? → date-fns');
    expect(item!.ref).toMatchObject({ flowId: runId, count: '2', unreviewed: '2' });
    // also under "Agent activity", never under "Needs a decision"
    expect(await flowItem(bartek.token, runId, 'agent_activity')).not.toBeNull();
    expect(await flowItem(bartek.token, runId, 'needs_action')).toBeNull();
    // the other DM member could have answered: they see it too
    expect(await flowItem(cezary.token, runId)).not.toBeNull();
    // an admin outside the DM, and a member outside it: nothing, and the lists are "not found"
    for (const outsider of [ala, dorota]) {
      expect(await flowItem(outsider.token, runId)).toBeNull();
      expect((await api('GET', `/api/agents/flows/${runId}/decisions`, outsider.token)).status).toBe(404);
      expect((await api('GET', `/api/agents/runs/${runId}/decisions`, outsider.token)).status).toBe(404);
    }
    const ids = (await api<FlowDecisionsResponse>('GET', `/api/agents/flows/${runId}/decisions`, bartek.token)).body;
    expect(ids.decisions).toHaveLength(2);
    expect(ids.actionable).toHaveLength(2);
    const first = ids.decisions[0]!;
    expect((await api('POST', `/api/agents/decisions/${first.id}/confirm`, ala.token)).status).toBe(404);
    expect((await api('POST', `/api/agents/decisions/${first.id}/confirm`, dorota.token)).status).toBe(404);
  });

  it('comes back unread when the agent decides again', async () => {
    const runId = await longRun(bartek, null);
    await agents().recordDecision({ runId, decision: decision() });
    const item = (await flowItem(bartek.token, runId))!;
    expect(item.unread).toBe(true);
    expect((await api('POST', '/api/dashboard/inbox/state', bartek.token, { items: [{ id: item.id, conversationId: item.conversationId }], read: true })).status).toBe(200);
    expect((await flowItem(bartek.token, runId))!.unread).toBe(false);
    await new Promise((r) => setTimeout(r, 15));
    await agents().recordDecision({ runId, decision: decision('Which date format?') });
    const again = (await flowItem(bartek.token, runId))!;
    expect(again.unread).toBe(true);
    expect(again.ref?.['count']).toBe('2');
  });

  it('a channel run: an admin who may read it is not addressed in Inbox but may act on the run page', async () => {
    const channel = (await api<{ channel: ChannelSummary }>('POST', '/api/chat/channels', bartek.token, { name: `dinbox-${Date.now()}`, kind: 'public' })).body.channel;
    const runId = await longRun(bartek, channel.id);
    const d = await agents().recordDecision({ runId, decision: decision() });
    // dorota is not a member of the channel: not addressed, may read the run, may not act
    expect(await flowItem(dorota.token, runId)).toBeNull();
    const asDorota = await api<RunDecisionsResponse>('GET', `/api/agents/runs/${runId}/decisions`, dorota.token);
    expect(asDorota.status).toBe(200);
    expect(asDorota.body.actionable).toEqual([]);
    expect((await api('POST', `/api/agents/decisions/${d.id}/confirm`, dorota.token)).status).toBe(403);
    // ala (admin) reads it and may act
    expect(await flowItem(ala.token, runId)).toBeNull();
    const asAla = await api<RunDecisionsResponse>('GET', `/api/agents/runs/${runId}/decisions`, ala.token);
    expect(asAla.body.actionable).toEqual([d.id]);
  });
});

describe('"OK, keep it"', () => {
  it('confirms once (one event), is idempotent, refuses API tokens and answers 409 after a change', async () => {
    const runId = await longRun(bartek, null);
    const d = await agents().recordDecision({ runId, decision: decision() });
    const other = await agents().recordDecision({ runId, decision: decision('Which date format?') });

    const token = await t.auth.createApiToken(bartek.user.id, 'script');
    const byToken = await api<{ error: { key: string } }>('POST', `/api/agents/decisions/${d.id}/confirm`, token.token);
    expect(byToken.status).toBe(403);
    expect(byToken.body.error.key).toBe('agentDecisionAppOnly');

    const first = await api<{ decision: AgentDecision }>('POST', `/api/agents/decisions/${d.id}/confirm`, bartek.token);
    expect(first.status).toBe(200);
    expect(first.body.decision.status).toBe('confirmed');
    const again = await api<{ decision: AgentDecision }>('POST', `/api/agents/decisions/${d.id}/confirm`, bartek.token);
    expect(again.status).toBe(200);
    expect(again.body.decision.status).toBe('confirmed');
    expect(changed.filter((e) => e.decision.id === d.id).map((e) => [e.previousStatus, e.decision.status])).toEqual([['decided', 'confirmed']]);

    // someone changed the other one meanwhile (PR 4's "Change to…"): first click wins
    await t.db`UPDATE agent_run_decisions SET status = 'change_requested', change_key = 'B', change_at = now() WHERE id = ${other.id}`;
    const late = await api<{ error: { code: string } }>('POST', `/api/agents/decisions/${other.id}/confirm`, bartek.token);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('decision_already_changed');

    // reviewed decisions no longer make the item unread; the counter drops to zero for this flow
    const item = (await flowItem(bartek.token, runId))!;
    expect(item.unread).toBe(false);
    expect(item.ref?.['unreviewed']).toBe('0');
  });
});

describe('dashboard counter and Notice Island', () => {
  it('counts the unreviewed decisions reported to the viewer', async () => {
    const before = (await api<DashboardData>('GET', '/api/dashboard', cezary.token)).body.counters.agentDecisions?.unreviewed ?? 0;
    const runId = await longRun(cezary, null);
    await agents().recordDecision({ runId, decision: decision() });
    const after = (await api<DashboardData>('GET', '/api/dashboard', cezary.token)).body.counters.agentDecisions;
    expect(after).toMatchObject({ unreviewed: before + 1, latestRunId: runId });
    expect(after!.today).toBeGreaterThanOrEqual(1);
  });

  it('one plain notice "N decisions to review" to the person when the flow ends, none without unreviewed decisions', async () => {
    const runId = await longRun(bartek, null);
    await agents().recordDecision({ runId, decision: decision() });
    await agents().recordDecision({ runId, decision: decision('Which date format?') });
    notifications.length = 0;
    await t.bus.emit('agent.run.finished', { runId, agentId, status: 'succeeded', result: null, error: null });
    await new Promise((r) => setTimeout(r, 100));
    const mine = notifications.filter((n) => n.notification.link === `/agents/runs/${runId}#agent-decisions`);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.users).toEqual([bartek.user.id]);
    // kind `agent`: never a decision sound or a sticky notice
    expect(mine[0]!.notification).toMatchObject({ kind: 'agent', link: `/agents/runs/${runId}#agent-decisions` });
    expect(mine[0]!.notification.title).toContain('2');
    // the same end reported again: no second notice
    await t.bus.emit('agent.run.finished', { runId, agentId, status: 'succeeded', result: null, error: null });
    await new Promise((r) => setTimeout(r, 100));
    expect(notifications.filter((n) => n.notification.link === `/agents/runs/${runId}#agent-decisions`)).toHaveLength(1);

    // the flow budget parks a flow (PR 7): one "paused" notice per stop
    const parked = await longRun(cezary, null);
    await agents().recordDecision({ runId: parked, decision: decision() });
    const flow = { flowId: parked, orgId, status: 'parked', stop: { at: new Date().toISOString() } } as unknown as HiveEventMap['agent.flow_budget.changed']['flow'];
    await t.bus.emit('agent.flow_budget.changed', { flow });
    await t.bus.emit('agent.flow_budget.changed', { flow });
    await new Promise((r) => setTimeout(r, 100));
    const paused = notifications.filter((n) => n.notification.link === `/agents/runs/${parked}#agent-decisions`);
    expect(paused).toHaveLength(1);
    expect(paused[0]!.users).toEqual([cezary.user.id]);

    // a flow whose decisions were all reviewed ends quietly
    const quiet = await longRun(bartek, null);
    const d = await agents().recordDecision({ runId: quiet, decision: decision() });
    expect((await api('POST', `/api/agents/decisions/${d.id}/confirm`, bartek.token)).status).toBe(200);
    await t.bus.emit('agent.run.finished', { runId: quiet, agentId, status: 'succeeded', result: null, error: null });
    await new Promise((r) => setTimeout(r, 100));
    expect(notifications.filter((n) => n.notification.link?.startsWith(`/agents/runs/${quiet}#`))).toHaveLength(0);
  });
});
