import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatService, Id, Message, PostMessageInput } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { automationsInternals } from './index.ts';
import type { AutomationDef, AutomationRunRecord, IntegrationSummary } from './types.ts';

// PLQ-641 (D86): automations turned off in an org: no trigger starts a run there (event, webhook,
// poll, schedule), webhook deliveries answer 404 `module_off`, and turning it on again replays
// nothing from the time it was off.

let t: TestApp;
let owner: { token: string; id: Id };
let orgId: Id;
let projectId: Id;
const channelId = randomUUID();
const posted: string[] = [];
let pulls: unknown[] = [];
let fetches = 0;

const internals = () => automationsInternals(t.services.automations)!;

async function api<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(owner.token), 'x-hive-org': orgId }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function createAutomation(body: unknown): Promise<AutomationDef> {
  const res = await api<{ automation: AutomationDef }>('POST', '/api/automations', body);
  if (res.status !== 201) throw new Error(`create failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.automation;
}

async function runsOf(id: Id): Promise<AutomationRunRecord[]> {
  await internals().engine.idle();
  return t.db<AutomationRunRecord[]>`SELECT id, status, trigger_kind FROM automation_runs WHERE automation_id = ${id}`;
}

const setModule = async (enabled: boolean) => {
  const res = await api('PUT', `/api/orgs/${orgId}/modules/automations`, { enabled });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};

const pr = (n: number, created: string) => ({
  number: n,
  title: `PR ${n}`,
  body: '',
  html_url: `https://github.com/acme/web/pull/${n}`,
  state: 'open',
  user: { login: 'ala' },
  head: { ref: `b${n}`, sha: `sha${n}` },
  base: { ref: 'main' },
  created_at: created,
  updated_at: created,
  closed_at: null,
});

function deliverWebhook(pull: unknown) {
  const body = JSON.stringify({ action: 'opened', pull_request: pull, repository: { full_name: 'acme/web' }, sender: { login: 'ala' } });
  const sig = `sha256=${createHmac('sha256', 'whsec').update(body).digest('hex')}`;
  return t.app.inject({
    method: 'POST',
    url: `/api/plugins/github/webhook?org=${orgId}`,
    headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': sig },
    payload: body,
  });
}

async function docEvent(title: string): Promise<void> {
  await t.bus.emit('knowledge.doc.changed', { change: 'created', doc: { id: randomUUID(), title, scope: { kind: 'org', orgId } } } as never);
  await t.bus.idle();
}
const makeDue = () => t.db`UPDATE automation_pollers SET next_poll_at = now() - interval '1 second' WHERE org_id = ${orgId}`;

beforeAll(async () => {
  t = await createTestApp({ modules: ['automations'], env: { HIVE_AUTOMATIONS_BACKGROUND: '0' } });
  const a = await t.login('owner@example.com', 'Ola');
  owner = { token: a.token, id: a.user.id };
  orgId = (await t.identity.listOrgs(owner.id))[0]!.id;
  const chat = {
    async postMessage(input: PostMessageInput) {
      posted.push(input.body);
      return {
        id: randomUUID(),
        channelId: input.channelId,
        threadId: null,
        author: input.author,
        body: input.body,
        mentions: [],
        reactions: [],
        attachments: [],
        replyCount: 0,
        metadata: {},
        editedAt: null,
        deletedAt: null,
        createdAt: new Date().toISOString(),
      } satisfies Message;
    },
    async getChannel(id: string) {
      return id === channelId ? { id, orgId, kind: 'public' } : null;
    },
    canRead: async () => true,
    canWrite: async () => true,
  };
  t.services.provide('chat', chat as unknown as ChatService);
  const res = await t.app.inject({ method: 'POST', url: '/api/projects', headers: { ...t.bearer(owner.token), 'x-hive-org': orgId }, payload: { name: 'Web' } });
  projectId = res.json<{ project: { id: string } }>().project.id;
  const gh = await api<{ integration: IntegrationSummary }>('PUT', '/api/automations/integrations/github', {
    enabled: true,
    settings: { token: 'ghp_test', webhookSecret: 'whsec', repos: [{ projectId, repo: 'acme/web' }] },
  });
  expect(gh.status, JSON.stringify(gh.body)).toBe(200);
  internals().integrations.fetchImpl = (async () => {
    fetches++;
    return new Response(JSON.stringify(pulls), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});

afterAll(() => t?.close());

describe('automations turned off in an org (PLQ-641, D86)', () => {
  let onEvent: AutomationDef;
  let onWebhook: AutomationDef;
  let daily: AutomationDef;

  beforeAll(async () => {
    onEvent = await createAutomation({ name: 'Doc → message', trigger: { kind: 'event', event: 'knowledge.doc.changed' }, actions: [{ kind: 'post_message', channelId, body: 'doc {{doc.title}}' }] });
    onWebhook = await createAutomation({
      name: 'PR → message',
      trigger: { kind: 'webhook', source: 'github', event: 'pull_request.opened' },
      actions: [{ kind: 'post_message', channelId, body: 'PR #{{pr.number}}' }],
    });
    daily = await createAutomation({
      name: 'Digest',
      trigger: { kind: 'schedule', preset: { type: 'daily', time: '09:00' }, timezone: 'UTC', catchUp: 'all' },
      actions: [{ kind: 'post_message', channelId, body: 'digest {{scheduledAt}}' }],
    });
    pulls = [pr(1, '2026-11-20T10:00:00Z')];
    expect((await api('PUT', '/api/automations/integrations/github/polling', { enabled: true, intervalSeconds: 120 })).status).toBe(200);
    // baseline while on
    const baseline = await api<{ results: { ok: boolean; fired: number }[] }>('POST', '/api/automations/integrations/github/poll');
    expect(baseline.body.results).toEqual([expect.objectContaining({ ok: true, fired: 0 })]);
  });

  it('works while the module is on', async () => {
    await docEvent('on');
    expect(await runsOf(onEvent.id)).toHaveLength(1);
    expect(posted).toContain('doc on');
  });

  it('while off: events, webhooks, polls and schedules start nothing; the API answers module_off', async () => {
    await setModule(false);
    expect((await api<{ error: { code: string } }>('GET', '/api/automations')).body.error.code).toBe('module_off');

    await docEvent('off');
    expect(await runsOf(onEvent.id)).toHaveLength(1);

    const hook = await deliverWebhook(pr(2, '2026-11-21T10:00:00Z'));
    expect(hook.statusCode).toBe(404);
    expect(hook.json<{ error: { code: string } }>().error.code).toBe('module_off');
    // a direct trigger (e.g. the marketplace alias /webhooks/<app>/<orgId>) is dropped too
    expect(await t.services.automations.emitTrigger({ orgId, kind: 'webhook', source: 'github', event: 'pull_request.opened', payload: { pr: { number: 9 } } })).toEqual({ runIds: [] });
    expect(await runsOf(onWebhook.id)).toHaveLength(0);

    // polling: no call to the app; the cursor is cleared so nothing is replayed later
    pulls = [pr(3, '2026-11-22T10:00:00Z'), pr(1, '2026-11-20T10:00:00Z')];
    await makeDue();
    const before = fetches;
    await internals().polls.tick();
    expect(fetches).toBe(before);
    const [poller] = await t.db<{ cursor: string | null; nextPollAt: string }[]>`SELECT cursor, next_poll_at FROM automation_pollers WHERE org_id = ${orgId} AND scope = 'integration'`;
    expect(poller!.cursor).toBeNull();
    expect(new Date(poller!.nextPollAt).getTime()).toBeGreaterThan(Date.now());

    // a scheduler tick is claimed and dropped
    expect(await internals().engine.fireSchedule(daily.id, new Date('2026-11-23T09:00:00Z'))).toBeNull();
    // missed ticks (server down while off) are claimed, never run, even with catch-up "all"
    await t.db`UPDATE automations SET schedule_anchor = ${'2026-11-20T09:00:00Z'}, last_fired_slot = NULL WHERE id = ${daily.id}`;
    expect(await internals().engine.catchUp(daily.id, new Date('2026-11-23T10:00:00Z'))).toEqual({ missed: 3, runIds: [] });
    expect(await runsOf(daily.id)).toHaveLength(0);
    expect(posted.filter((p) => !p.startsWith('doc on'))).toEqual([]);
  });

  it('on again: no backlog replay, new triggers run', async () => {
    await setModule(true);
    // the schedule resumes from now: the ticks from the time it was off are not caught up
    expect((await internals().engine.catchUp(daily.id, new Date('2026-11-23T10:00:00Z'))).missed).toBe(0);
    expect(await runsOf(daily.id)).toHaveLength(0);

    // the first poll only sets a new baseline: PR 3 (opened while off) is not delivered
    await makeDue();
    const first = await internals().polls.tick();
    expect(first.filter((o) => o.state?.scope === 'integration')).toEqual([expect.objectContaining({ ok: true, fired: 0 })]);
    expect(await runsOf(onWebhook.id)).toHaveLength(0);
    pulls = [pr(4, '2026-11-24T10:00:00Z'), pr(3, '2026-11-22T10:00:00Z')];
    await makeDue();
    const second = await internals().polls.tick();
    expect(second.filter((o) => o.state?.scope === 'integration')).toEqual([expect.objectContaining({ ok: true, fired: 1 })]);
    expect(await runsOf(onWebhook.id)).toHaveLength(1);

    expect((await deliverWebhook(pr(5, '2026-11-25T10:00:00Z'))).statusCode).toBe(202);
    expect(await runsOf(onWebhook.id)).toHaveLength(2);
    await docEvent('again');
    expect(await runsOf(onEvent.id)).toHaveLength(2);
    expect(posted).not.toContain('doc off');
    expect(posted).not.toContain('PR #3');
  });
});
