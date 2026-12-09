import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentRunDetails, AuthTokenResponse, DashboardData, Handoff, HiveNotification, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../test/fake-provider.ts';
import type { TeamServiceImpl } from './service.ts';

// PLQ-641 (D86): team turned off in an org: limit sharing and handoffs answer 404 `module_off`, a run
// blocked on its payer's limit gets no handoff offer (the caller pays, D9 unchanged), a running
// handoff still finishes, and turning it on again restores everything (data kept).

let t: TestApp;
let ala: AuthTokenResponse;
let bartek: AuthTokenResponse;
let orgId: Id;
let agentId: Id;
let pluginsDir: string;
let catalogDir: string;
const notifications: { users: Id[]; n: HiveNotification }[] = [];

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

const limits = (used: number) => ({ provider: 'claude', windows: [{ id: 'five_hour', label: '5 hours', usedPercent: used, resetsAt: null }], fetchedAt: new Date().toISOString(), stale: false });
const team = () => t.services.get('team') as TeamServiceImpl;
const setModule = async (enabled: boolean) => expect((await api('PUT', `/api/orgs/${orgId}/modules/team`, ala.token, { enabled })).status).toBe(200);
const handoffOffers = () => notifications.filter((x) => x.users.includes(ala.user.id) && x.n.link?.includes('handoff=1'));

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-team-off-catalog-'));
  t = await createTestApp({
    modules: ['agents', 'team', 'dashboard', 'runners', 'chat'],
    env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir, HIVE_AGENT_RUNTIME: 'sdk', HIVE_TEAM_BACKGROUND: '0' },
  });
  ala = await t.login('ala@example.com', 'Ala');
  bartek = await t.login('bartek@example.com', 'Bartek');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  fakeState().connected = true;
  agentId = (await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Pomocnik', permissions: 'full' })).body.agent.id;
  t.bus.on('notification', ({ notification }, meta) => {
    const audience = meta.audience;
    notifications.push({ users: audience && !Array.isArray(audience) && 'users' in audience ? (audience.users ?? []) : [], n: notification });
  });
  await t.services.get('providers').recordLimits(bartek.user.id, 'claude', limits(20));
  expect((await api('PUT', '/api/team/settings', bartek.token, { visibility: 'org', acceptsRequests: true })).status).toBe(200);
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

/** a finished run of Ala's, reported as stopped by her used-up limit */
async function blockedRun(): Promise<Id> {
  const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, ala.token, { prompt: 'Work' });
  const runId = started.body.run.id;
  await waitFor(async () => ((await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, ala.token)).body.run.status !== 'running' ? true : null));
  await t.bus.idle();
  await team().onRunFinished({ runId, status: 'failed', result: null, error: 'Your Claude limit is used up (5-hour window, resets at 15:00).' });
  return runId;
}

describe('team turned off in an org (PLQ-641, D86)', () => {
  let pending: Handoff;

  it('shares limits and offers a handoff while on', async () => {
    expect((await api<{ members: unknown[] }>('GET', '/api/team/limits', ala.token)).body.members).toHaveLength(2);
    expect(await team().canSeeLimits(orgId, ala.user.id, bartek.user.id)).toBe(true);
    const before = handoffOffers().length;
    await blockedRun();
    expect(handoffOffers().length).toBe(before + 1);
    const created = await api<{ handoff: Handoff }>('POST', '/api/team/handoffs', ala.token, { executorId: bartek.user.id, agentId, prompt: 'Later', source: { kind: 'manual' } });
    expect(created.status).toBe(201);
    pending = created.body.handoff;
  });

  it('while off: sharing and handoffs refused with module_off, no handoff offer, no handoff card', async () => {
    await setModule(false);
    for (const [method, url, token, body] of [
      ['GET', '/api/team/limits', ala.token, undefined],
      ['PUT', '/api/team/settings', bartek.token, { visibility: 'nobody' }],
      ['POST', '/api/team/handoffs', ala.token, { executorId: bartek.user.id, agentId, prompt: 'x', source: { kind: 'manual' } }],
      ['POST', `/api/team/handoffs/${pending.id}/decide`, bartek.token, { decision: 'accept', runnerTarget: 'server' }],
    ] as const) {
      const res = await api<{ error: { code: string } }>(method, url, token, body);
      expect(res.status, `${method} ${url}`).toBe(404);
      expect(res.body.error.code).toBe('module_off');
    }
    // the service refuses as well (other modules reach it without the route guard)
    await expect(team().limits(orgId, ala.user.id)).rejects.toMatchObject({ status: 404, code: 'module_off' });
    await expect(team().create(orgId, ala.user.id, { executorId: bartek.user.id, agentId, prompt: 'x', source: { kind: 'manual' } })).rejects.toMatchObject({ code: 'module_off' });
    await expect(team().decide(pending.id, bartek.user.id, { decision: 'accept', runnerTarget: 'server' })).rejects.toMatchObject({ code: 'module_off' });
    expect(await team().canSeeLimits(orgId, ala.user.id, bartek.user.id)).toBe(false);
    expect(await team().canSeeLimits(orgId, ala.user.id, ala.user.id)).toBe(true);
    expect(await team().pendingFor(orgId, bartek.user.id)).toEqual([]);

    // the dashboard shows neither the team limits nor the handoff card
    const dash = (await api<DashboardData>('GET', '/api/dashboard', bartek.token)).body;
    expect(dash.teamLimits).toBeNull();
    expect(dash.decisions.filter((d) => d.kind === 'handoff')).toEqual([]);

    // a run blocked on the payer's limit: no handoff offered (the caller pays, D9)
    const before = handoffOffers().length;
    await blockedRun();
    expect(handoffOffers().length).toBe(before);
  });

  it('on again: everything is back, the pending request included', async () => {
    await setModule(true);
    expect((await api<{ members: unknown[] }>('GET', '/api/team/limits', ala.token)).body.members).toHaveLength(2);
    expect((await team().pendingFor(orgId, bartek.user.id)).map((h) => h.id)).toEqual([pending.id]);
    const rejected = await api<{ handoff: Handoff }>('POST', `/api/team/handoffs/${pending.id}/decide`, bartek.token, { decision: 'reject' });
    expect(rejected.body.handoff.status).toBe('rejected');
  });
});
