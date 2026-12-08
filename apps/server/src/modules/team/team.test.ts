import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentRunDetails, AuthTokenResponse, DashboardData, Handoff, Id, TeamLimitsResponse, TeamSettings } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../test/fake-provider.ts';
import { renderServerMessage, systemMessageI18n } from '@hive/contracts';
import { autoAccepts, availableOf, handoffRequestMessage, limitsVisible } from './service.ts';

let t: TestApp;
let ala: AuthTokenResponse;
let bartek: AuthTokenResponse;
let celina: AuthTokenResponse;
let pluginsDir: string;
let catalogDir: string;
let agentId: Id;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const limits = (used: number) => ({ provider: 'claude', windows: [{ id: 'five_hour', label: '5 godzin', usedPercent: used, resetsAt: null }], fetchedAt: new Date().toISOString(), stale: false });

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 5000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timeout');
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-team-catalog-'));
  t = await createTestApp({
    modules: ['agents', 'team', 'dashboard', 'runners', 'chat'],
    env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir, HIVE_AGENT_RUNTIME: 'sdk', HIVE_TEAM_BACKGROUND: '0' },
  });
  ala = await t.login('ala@example.com', 'Ala');
  bartek = await t.login('bartek@example.com', 'Bartek');
  celina = await t.login('celina@example.com', 'Celina');
  fakeState().connected = true;
  const res = await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Pomocnik', permissions: 'full' });
  agentId = res.body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('rules', () => {
  const base: TeamSettings = { visibility: 'nobody', selectedUserIds: [], acceptsRequests: true, autoAcceptFrom: ['a'], autoAcceptMinFree5h: 50, autoAcceptMaxTurns: null, defaultRunner: 'server' };
  it('visibility, availability and auto-accept', () => {
    expect(limitsVisible(base, 'x', 'x')).toBe(true);
    expect(limitsVisible(base, 'a', 'x')).toBe(false);
    expect(limitsVisible({ ...base, visibility: 'selected', selectedUserIds: ['a'] }, 'a', 'x')).toBe(true);
    expect(limitsVisible({ ...base, visibility: 'org' }, 'b', 'x')).toBe(true);
    expect(availableOf(limits(30))).toBe(70);
    expect(availableOf(null)).toBeNull();
    expect(autoAccepts(base, 'a', limits(30))).toBe(true);
    expect(autoAccepts(base, 'a', limits(80))).toBe(false);
    expect(autoAccepts(base, 'a', null)).toBe(false);
    expect(autoAccepts({ ...base, autoAcceptMinFree5h: null }, 'a', null)).toBe(true);
    expect(autoAccepts(base, 'b', limits(0))).toBe(false);
    expect(autoAccepts({ ...base, acceptsRequests: false }, 'a', limits(0))).toBe(false);
  });
});

describe('team limits', () => {
  it('shows only the limits people share, sorted by what is free', async () => {
    const providers = t.services.get('providers');
    await providers.recordLimits(bartek.user.id, 'claude', limits(20));
    await providers.recordLimits(celina.user.id, 'claude', limits(60));
    let view = (await api<TeamLimitsResponse>('GET', '/api/team/limits', ala.token)).body;
    expect(view.members.map((m) => m.userId)).toEqual([ala.user.id]);

    expect((await api('PUT', '/api/team/settings', bartek.token, { visibility: 'org', acceptsRequests: true })).status).toBe(200);
    expect((await api('PUT', '/api/team/settings', celina.token, { visibility: 'selected', selectedUserIds: [ala.user.id], acceptsRequests: true })).status).toBe(200);
    expect((await api('PUT', '/api/team/settings', celina.token, { selectedUserIds: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(400);
    view = (await api<TeamLimitsResponse>('GET', '/api/team/limits', ala.token)).body;
    expect(view.members.map((m) => m.name)).toEqual(['Ala', 'Bartek', 'Celina']);
    expect(view.members.find((m) => m.name === 'Bartek')).toMatchObject({ available: 80, acceptsRequests: true, fiveHour: { usedPercent: 20 } });
    expect(view.suggestedUserId).toBe(bartek.user.id);
    // Bartek is not in Celina's selection
    const forBartek = (await api<TeamLimitsResponse>('GET', '/api/team/limits', bartek.token)).body;
    expect(forBartek.members.map((m) => m.name)).not.toContain('Celina');
  });
});

describe('handoffs', () => {
  it('asks, accepts and runs on the executor account; results go back with usage and audit', async () => {
    const refused = await api<{ error: { message: string } }>('POST', '/api/team/handoffs', bartek.token, { executorId: ala.user.id, agentId, prompt: 'x', source: { kind: 'manual' } });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toMatch(/does not accept requests/);

    const created = await api<{ handoff: Handoff }>('POST', '/api/team/handoffs', ala.token, {
      executorId: bartek.user.id,
      agentId,
      prompt: 'Prepare a report',
      source: { kind: 'manual', title: 'Weekly report' },
      estimate: 'ok. 5 tur',
      maxTurns: 5,
    });
    expect(created.status).toBe(201);
    const h = created.body.handoff;
    expect(h).toMatchObject({ status: 'pending', executorName: 'Bartek', requesterName: 'Ala', agentName: 'Pomocnik', estimate: 'ok. 5 tur' });

    // the executor sees it on the dashboard; the requester cannot decide
    const dash = (await api<DashboardData>('GET', '/api/dashboard', bartek.token)).body;
    expect(dash.decisions).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'handoff', ref: { handoffId: h.id }, from: 'Ala' })]));
    // PLQ-490 (D42): the card in the viewer's language (the language the client shows)
    const card = async (locale: string) => {
      const res = await t.app.inject({ method: 'GET', url: '/api/dashboard', headers: { ...t.bearer(bartek.token), 'x-hive-locale': locale } });
      return (res.json() as DashboardData).decisions.find((d) => d.kind === 'handoff' && d.ref['handoffId'] === h.id);
    };
    expect(await card('en')).toMatchObject({ title: 'Handoff request: Weekly report', detail: 'agent Pomocnik · ok. 5 tur' });
    expect(await card('pl')).toMatchObject({ title: 'Prośba o przekazanie pracy: Weekly report', detail: 'agent Pomocnik · ok. 5 tur' });
    expect((await api('POST', `/api/team/handoffs/${h.id}/decide`, ala.token, { decision: 'accept' })).status).toBe(403);
    expect((await api('GET', `/api/team/handoffs/${h.id}`, celina.token)).status).toBe(404);

    const accepted = await api<{ handoff: Handoff }>('POST', `/api/team/handoffs/${h.id}/decide`, bartek.token, { decision: 'accept', runnerTarget: 'server' });
    expect(accepted.status).toBe(200);
    expect(accepted.body.handoff.status).toBe('running');
    const runId = accepted.body.handoff.runId!;
    const run = (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, bartek.token)).body.run;
    expect(run).toMatchObject({ actingUserId: ala.user.id, executorUserId: bartek.user.id });

    const done = await waitFor(async () => {
      const x = (await api<{ handoff: Handoff }>('GET', `/api/team/handoffs/${h.id}`, ala.token)).body.handoff;
      return x.status === 'done' ? x : null;
    });
    expect(done.usage).toMatchObject({ inputTokens: 10, outputTokens: 3 });
    // the session used the executor's Claude config dir
    expect(fakeState().sessions.at(-1)!.configDir).toContain(bartek.user.id);
    expect(fakeState().sessions.at(-1)!.maxTurns).toBe(5);

    const audit = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE target = ${h.id} ORDER BY created_at`;
    expect(audit.map((a) => a.action)).toEqual(['team.handoff.requested', 'team.handoff.accepted', 'team.handoff.finished']);
    expect((await api('POST', `/api/team/handoffs/${h.id}/decide`, bartek.token, { decision: 'reject' })).status).toBe(409);
  });

  it('auto-accepts from chosen people while enough of the window is free', async () => {
    await api('PUT', '/api/team/settings', celina.token, { autoAcceptFrom: [ala.user.id], autoAcceptMinFree5h: 30, autoAcceptMaxTurns: 3 });
    // Celina has 40% free → auto-accepted
    const res = await api<{ handoff: Handoff }>('POST', '/api/team/handoffs', ala.token, { executorId: celina.user.id, agentId, prompt: 'Quick', source: { kind: 'manual' }, maxTurns: 10 });
    expect(res.body.handoff).toMatchObject({ status: 'running', autoAccepted: true, maxTurns: 3 });
    // below the threshold → waits for Celina
    await t.services.get('providers').recordLimits(celina.user.id, 'claude', limits(90));
    const waiting = await api<{ handoff: Handoff }>('POST', '/api/team/handoffs', ala.token, { executorId: celina.user.id, agentId, prompt: 'Later', source: { kind: 'manual' } });
    expect(waiting.body.handoff.status).toBe('pending');
    const rejected = await api<{ handoff: Handoff }>('POST', `/api/team/handoffs/${waiting.body.handoff.id}/decide`, celina.token, { decision: 'reject', comment: 'Not today' });
    expect(rejected.body.handoff).toMatchObject({ status: 'rejected', comment: 'Not today' });
  });

  it('hands off one of my runs, never someone else’s', async () => {
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, ala.token, { prompt: 'A task from Ala' });
    const runId = started.body.run.id;
    expect((await api('POST', '/api/team/handoffs', celina.token, { executorId: bartek.user.id, source: { kind: 'run', id: runId } })).status).toBe(403);
    const ok = await api<{ handoff: Handoff }>('POST', '/api/team/handoffs', ala.token, { executorId: bartek.user.id, source: { kind: 'run', id: runId } });
    expect(ok.status).toBe(201);
    expect(ok.body.handoff).toMatchObject({ prompt: 'A task from Ala', agentId, source: { kind: 'run', id: runId } });
    const cancelled = await api<{ handoff: Handoff }>('POST', `/api/team/handoffs/${ok.body.handoff.id}/cancel`, ala.token, {});
    expect(cancelled.body.handoff.status).toBe('cancelled');
  });
});

describe('dashboard', () => {
  it('merges contributions and survives a failing contributor', async () => {
    t.services.get('dashboard').register({
      id: 'broken',
      async collect() {
        throw new Error('nope');
      },
    });
    const res = await api<DashboardData>('GET', '/api/dashboard', ala.token);
    expect(res.status).toBe(200);
    expect(res.body.unavailable).toEqual(['broken']);
    expect(res.body.counters.devices).toEqual({ online: 0, total: 0 });
    expect(res.body.counters.agents).toMatchObject({ working: expect.any(Number) });
    expect(res.body.activity.some((a) => a.kind === 'agent_finished')).toBe(true);
    expect(res.body.limits?.windows[0]).toMatchObject({ id: 'five_hour' });
    expect(res.body.teamLimits).toMatchObject({ visible: 2 });
    expect((await api('GET', '/api/dashboard?projectId=00000000-0000-4000-8000-000000000000', ala.token)).status).toBe(400);
  });
});

describe('handoff request DM (PLQ-490)', () => {
  it('is one message key, rendered in each reader language', () => {
    const full = handoffRequestMessage({ title: 'Weekly report', agent: 'Pomocnik', scope: '5 turns', url: '/team?handoff=1' });
    expect(full.key).toBe('notice.handoffRequestAgentScope');
    expect(renderServerMessage('en', full)).toBe('**Handoff request** (Team limits): Weekly report, agent Pomocnik\nScope: 5 turns\n[Accept or reject](/team?handoff=1)');
    expect(renderServerMessage('pl', full)).toBe('**Prośba o przekazanie pracy** (Limity zespołu): Weekly report, agent Pomocnik\nZakres: 5 turns\n[Przyjmij lub odrzuć](/team?handoff=1)');
    expect(handoffRequestMessage({ title: 'X', agent: null, scope: null, url: '/u' }).key).toBe('notice.handoffRequest');
    expect(handoffRequestMessage({ title: 'X', agent: 'A', scope: null, url: '/u' }).key).toBe('notice.handoffRequestAgent');
    expect(handoffRequestMessage({ title: 'X', agent: null, scope: 's', url: '/u' }).key).toBe('notice.handoffRequestScope');
  });

  it('only the executor reads "Accept or reject"; the requester reads that the request was sent', async () => {
    const sent = handoffRequestMessage({ title: 'Weekly report', agent: 'Pomocnik', scope: null, url: '/team?handoff=1' }, true);
    expect(renderServerMessage('en', sent)).toBe('**Handoff request sent** (Team limits): Weekly report, agent Pomocnik\nWaiting for an answer. [Open the request](/team?handoff=1)');
    expect(renderServerMessage('pl', sent)).toBe('**Wysłano prośbę o przekazanie pracy** (Limity zespołu): Weekly report, agent Pomocnik\nCzeka na odpowiedź. [Otwórz prośbę](/team?handoff=1)');

    const created = await api<{ handoff: Handoff }>('POST', '/api/team/handoffs', ala.token, {
      executorId: bartek.user.id,
      agentId,
      prompt: 'Review it',
      source: { kind: 'manual', title: 'DM check' },
    });
    expect(created.status).toBe(201);
    const id = created.body.handoff.id;
    const [msg] = await t.db<{ body: string; metadata: unknown }[]>`
      SELECT m.body, m.metadata FROM chat_messages m WHERE m.author_kind = 'system' AND m.metadata->>'team' = 'handoff' AND m.body LIKE ${'%' + id + '%'}`;
    expect(msg).toBeDefined();
    // the stored English body (agents, search) is the executor's version
    expect(msg!.body).toContain('[Accept or reject]');
    expect(systemMessageI18n(msg!.metadata, bartek.user.id)?.key).toBe('notice.handoffRequestAgent');
    expect(systemMessageI18n(msg!.metadata, ala.user.id)?.key).toBe('notice.handoffSentAgent');
    expect(systemMessageI18n(msg!.metadata)?.key).toBe('notice.handoffRequestAgent');
  });
});
