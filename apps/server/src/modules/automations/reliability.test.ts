import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, vi, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChatService, CreateTaskInput, Id, Message, PostMessageInput, StartWorkflowRunInput, Task, TasksService, WorkflowRun, WorkflowsService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { CATCH_UP_GRACE_MS, missedTicks, ticksToRun } from './catchup.ts';
import { automationsInternals } from './index.ts';
import { backoffSeconds, clampInterval, PollersRepo, publicSettings, scrubSecrets } from './polling.ts';
import { renderDeep } from './template.ts';
import type { AutomationDef, AutomationRunRecord, IntegrationSummary, ScheduleTrigger } from './types.ts';

let t: TestApp;
let owner: { token: string; id: Id };
let member: { token: string; id: Id };
let orgId: Id;
let projectId: Id;
const channelId = randomUUID();

const posted: { channelId: string; body: string }[] = [];
const tasks = new Map<Id, Task>();
const dedupe = new Map<string, Id>();
const comments: { taskId: Id; body: string }[] = [];
const startedWorkflows: StartWorkflowRunInput[] = [];

function newTask(input: CreateTaskInput): Task {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    orgId: input.orgId,
    projectId: input.projectId,
    boardId: input.boardId ?? 'b',
    repoId: input.repoId ?? null,
    number: tasks.size + 1,
    title: input.title,
    description: input.description ?? '',
    status: 'todo',
    priority: input.priority ?? 'none',
    assignee: null,
    labels: input.labels ?? [],
    source: input.source ?? { kind: 'hive' },
    context: input.context ?? {},
    links: input.links ?? [],
    position: 0,
    createdBy: { kind: 'system' },
    createdAt: now,
    updatedAt: now,
    dueAt: null,
  };
}

function installFakes(app: TestApp): void {
  const taskService = {
    async createTask(input: CreateTaskInput) {
      const task = newTask(input);
      tasks.set(task.id, task);
      return task;
    },
    async createTaskDeduped(input: CreateTaskInput & { dedupeKey: string }) {
      const id = dedupe.get(input.dedupeKey);
      const open = id ? tasks.get(id) : undefined;
      if (open && open.status !== 'done') return { task: open, reused: true };
      const task = await taskService.createTask(input);
      dedupe.set(input.dedupeKey, task.id);
      return { task, reused: false };
    },
    async addComment(taskId: Id, body: string) {
      comments.push({ taskId, body });
      return { id: randomUUID(), taskId, body };
    },
    async getTask(id: Id) {
      return tasks.get(id) ?? null;
    },
  };
  const workflows = {
    getDefinition: async (id: string) => ({ id, orgId, createdBy: owner.id }),
    async startRun(input: StartWorkflowRunInput) {
      startedWorkflows.push(input);
      return {
        id: randomUUID(),
        workflowId: input.workflowId,
        workflowVersion: 1,
        orgId: input.orgId,
        projectId: null,
        taskId: input.taskId ?? null,
        status: 'running',
        context: {},
        startedBy: input.startedBy,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        steps: [],
      } satisfies WorkflowRun;
    },
  };
  const chat = {
    async postMessage(input: PostMessageInput) {
      posted.push({ channelId: input.channelId, body: input.body });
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
    async canRead() {
      return true;
    },
    async canWrite() {
      return true;
    },
  };
  app.services.provide('tasks', taskService as unknown as TasksService);
  app.services.provide('chatTasks', taskService as unknown as TasksService);
  app.services.provide('agentTasks', taskService as unknown as TasksService);
  app.services.provide('workflows', workflows as unknown as WorkflowsService);
  app.services.provide('chatWorkflows', workflows as unknown as WorkflowsService);
  app.services.provide('agentWorkflows', workflows as unknown as WorkflowsService);
  app.services.provide('taskWorkflows', workflows as unknown as WorkflowsService);
  app.services.provide('chat', chat as unknown as ChatService);
}

const internals = () => automationsInternals(t.services.automations)!;
const engine = () => internals().engine;

async function api<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, token = owner.token, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(token), 'x-hive-org': orgId }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function createAutomation(body: unknown): Promise<AutomationDef> {
  const res = await api<{ automation: AutomationDef }>('POST', '/api/automations', owner.token, body);
  if (res.status !== 201) throw new Error(`create failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.automation;
}

async function runsOf(id: Id): Promise<AutomationRunRecord[]> {
  await engine().idle();
  return (await api<{ runs: AutomationRunRecord[] }>('GET', `/api/automations/${id}/runs`)).body.runs;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['apps', 'automations'], env: { HIVE_AUTOMATIONS_BACKGROUND: '0' } });
  const a = await t.login('owner@example.com', 'Ola');
  const b = await t.login('member@example.com', 'Marek');
  owner = { token: a.token, id: a.user.id };
  member = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(owner.id))[0]!.id;
  installFakes(t);
  const res = await t.app.inject({ method: 'POST', url: '/api/projects', headers: { ...t.bearer(owner.token), 'x-hive-org': orgId }, payload: { name: 'Web' } });
  projectId = res.json<{ project: { id: string } }>().project.id;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await t?.close();
});

beforeEach(() => {
  posted.length = 0;
  comments.length = 0;
  startedWorkflows.length = 0;
});

describe('schedule catch-up (pure)', () => {
  const daily: ScheduleTrigger = { kind: 'schedule', cron: '0 9 * * *', timezone: 'UTC', preset: { type: 'daily', time: '09:00' } };

  it('finds ticks missed during downtime, respecting the grace period', () => {
    const since = new Date('2026-11-20T09:00:00Z');
    const now = new Date('2026-11-23T10:00:00Z');
    const m = missedTicks(daily, since, now);
    expect(m.total).toBe(3);
    expect(m.slots.map((d) => d.toISOString())).toEqual(['2026-11-21T09:00:00.000Z', '2026-11-22T09:00:00.000Z', '2026-11-23T09:00:00.000Z']);
    expect(missedTicks(daily, since, new Date(Date.parse('2026-11-21T09:00:00Z') + CATCH_UP_GRACE_MS - 1)).total).toBe(0);
    expect(missedTicks(daily, now, now).total).toBe(0);
  });

  it('caps the replayed ticks and handles interval schedules', () => {
    const hourly: ScheduleTrigger = { kind: 'schedule', cron: '0 * * * *', timezone: 'UTC', preset: { type: 'cron' } };
    const m = missedTicks(hourly, new Date('2026-11-20T00:00:00Z'), new Date('2026-11-22T00:30:00Z'), 5);
    expect(m.total).toBe(48);
    expect(m.slots).toHaveLength(5);
    expect(m.slots.at(-1)!.toISOString()).toBe('2026-11-22T00:00:00.000Z');
    const every15: ScheduleTrigger = { kind: 'schedule', cron: '* * * * *', timezone: 'UTC', preset: { type: 'interval', minutes: 15 } };
    const iv = missedTicks(every15, new Date('2026-11-20T10:00:00Z'), new Date('2026-11-20T11:05:00Z'));
    expect(iv.total).toBe(4);
    expect(iv.slots.at(-1)!.toISOString()).toBe('2026-11-20T11:00:00.000Z');
  });

  it('applies the policy', () => {
    const m = { slots: [new Date(1), new Date(2), new Date(3)], total: 3 };
    expect(ticksToRun('skip', m)).toEqual([]);
    expect(ticksToRun('once', m)).toEqual([new Date(3)]);
    expect(ticksToRun('all', m)).toHaveLength(3);
    expect(ticksToRun('once', { slots: [], total: 0 })).toEqual([]);
  });

  it('polling helpers clamp intervals and back off', () => {
    expect(clampInterval(5)).toBe(60);
    expect(clampInterval(10 ** 9)).toBe(7 * 24 * 3600);
    expect(backoffSeconds(300, 0)).toBe(300);
    expect(backoffSeconds(300, 1)).toBe(600);
    expect(backoffSeconds(300, 9)).toBe(3600);
  });

  it('poll params never see secret settings and errors never carry them', () => {
    const settings = { token: 'ghp_SECRET123', owner: 'acme' };
    const params = renderDeep({ repo: '{{settings.token}}/x', org: '{{settings.owner}}' }, { settings: publicSettings(settings, ['token']) });
    expect(JSON.stringify(params)).not.toContain('ghp_SECRET123');
    expect(params).toMatchObject({ org: 'acme' });
    expect(scrubSecrets('No access to the repository ghp_SECRET123/x', settings, ['token'])).toBe('No access to the repository ***/x');
    expect(scrubSecrets('a%2Fb ghp_SECRET123', { token: 'ghp_SECRET123' }, [])).toContain('ghp_SECRET123');
  });
});

describe('schedule catch-up', () => {
  async function scheduled(catchUp?: 'skip' | 'once' | 'all'): Promise<AutomationDef> {
    const a = await createAutomation({
      name: `Digest ${catchUp ?? 'default'}`,
      trigger: { kind: 'schedule', preset: { type: 'daily', time: '09:00' }, timezone: 'UTC', ...(catchUp ? { catchUp } : {}) },
      actions: [{ kind: 'post_message', channelId, body: 'Digest {{scheduledAt}} {{catchUp.index}}/{{catchUp.of}}' }],
    });
    await t.db`UPDATE automations SET schedule_anchor = ${'2026-11-20T09:00:00Z'}, last_fired_slot = NULL WHERE id = ${a.id}`;
    return a;
  }
  const now = new Date('2026-11-23T10:00:00Z');

  it('runs once by default with the number of missed ticks', async () => {
    const a = await scheduled();
    expect(a.trigger).not.toHaveProperty('catchUp');
    const res = await engine().catchUp(a.id, now);
    expect(res).toMatchObject({ missed: 3 });
    expect(res.runIds).toHaveLength(1);
    const runs = await runsOf(a.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ triggerKind: 'schedule', status: 'succeeded', triggerPayload: { scheduledAt: '2026-11-23T09:00:00.000Z', catchUp: { policy: 'once', missed: 3 } } });
    expect(posted.map((p) => p.body)).toEqual(['Digest 2026-11-23T09:00:00.000Z 1/1']);
    expect((await engine().catchUp(a.id, now)).missed).toBe(0);
  });

  it('runs all missed ticks in order', async () => {
    const a = await scheduled('all');
    const res = await engine().catchUp(a.id, now);
    expect(res.runIds).toHaveLength(3);
    expect(posted.map((p) => p.body)).toEqual(['Digest 2026-11-21T09:00:00.000Z 1/3', 'Digest 2026-11-22T09:00:00.000Z 2/3', 'Digest 2026-11-23T09:00:00.000Z 3/3']);
    expect((await engine().catchUp(a.id, now)).missed).toBe(0);
  });

  it('skips missed ticks when asked to', async () => {
    const a = await scheduled('skip');
    expect(await engine().catchUp(a.id, now)).toEqual({ missed: 3, runIds: [] });
    expect(await runsOf(a.id)).toEqual([]);
    expect((await engine().catchUp(a.id, now)).missed).toBe(0);
  });

  it('does not replay a disabled period or the old schedule', async () => {
    const a = await scheduled();
    expect((await api('PATCH', `/api/automations/${a.id}`, owner.token, { enabled: false })).status).toBe(200);
    expect((await api('PATCH', `/api/automations/${a.id}`, owner.token, { enabled: true })).status).toBe(200);
    expect((await engine().catchUp(a.id)).missed).toBe(0);
    await t.db`UPDATE automations SET schedule_anchor = ${'2026-11-20T09:00:00Z'} WHERE id = ${a.id}`;
    expect((await api('PATCH', `/api/automations/${a.id}`, owner.token, { trigger: { kind: 'schedule', preset: { type: 'daily', time: '10:00' }, timezone: 'UTC' } })).status).toBe(200);
    expect((await engine().catchUp(a.id)).missed).toBe(0);
  });

  it('validates the policy', async () => {
    const res = await api('POST', '/api/automations', owner.token, {
      name: 'x',
      trigger: { kind: 'schedule', preset: { type: 'daily', time: '09:00' }, catchUp: 'twice' },
      actions: [{ kind: 'post_message', channelId, body: 'x' }],
    });
    expect(res.status).toBe(400);
  });
});

describe('create_task reuses an open task', () => {
  it('comments on the open task instead of creating a duplicate, creates a new one when it is done', async () => {
    const a = await createAutomation({
      name: 'Sentry → zadanie',
      projectId,
      trigger: { kind: 'webhook', source: 'sentry', event: 'issue.*' },
      actions: [
        { id: 'task', kind: 'create_task', projectId, title: 'Error: {{issue.title}}', dedupeKey: 'sentry:{{issue.id}}' },
        { kind: 'run_workflow', workflowId: randomUUID() },
      ],
    });
    const fire = (action: string) =>
      t.services.automations.emitTrigger({
        orgId,
        kind: 'webhook',
        source: 'sentry',
        event: `issue.${action}`,
        payload: { issue: { id: '42', title: 'NPE' }, dedupeKey: `sentry:issue:42:${action}`, external: { kind: 'sentry', id: '42', url: 'https://sentry.io/i/42' } },
      });
    await fire('created');
    await fire('unresolved');
    let runs = await runsOf(a.id);
    expect(runs.map((r) => r.status)).toEqual(['no_changes', 'succeeded']);
    expect(runs[0]!.steps.map((s) => s.status)).toEqual(['no_changes', 'skipped']);
    expect(runs[0]!.steps[0]!.output).toMatchObject({ reused: true, reason: 'open_task_reused' });
    expect([...tasks.values()].filter((x) => x.title === 'Error: NPE')).toHaveLength(1);
    expect(startedWorkflows).toHaveLength(1);
    expect(startedWorkflows[0]!.idempotencyKey).toMatch(/^automation:/);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain('The event happened again');
    expect(comments[0]!.body).toContain('https://sentry.io/i/42');

    const first = [...tasks.values()].find((x) => x.title === 'Error: NPE')!;
    tasks.set(first.id, { ...first, status: 'done' });
    await fire('regressed');
    runs = await runsOf(a.id);
    expect(runs[0]!.status).toBe('succeeded');
    expect([...tasks.values()].filter((x) => x.title === 'Error: NPE')).toHaveLength(2);
  });
});

const pr = (n: number, created: string, sha = `sha${n}`) => ({
  number: n,
  title: `PR ${n}`,
  body: '',
  html_url: `https://github.com/acme/web/pull/${n}`,
  state: 'open',
  user: { login: 'ala' },
  head: { ref: `b${n}`, sha },
  base: { ref: 'main' },
  created_at: created,
  updated_at: created,
  closed_at: null,
});

describe('poll claims', () => {
  const repoAndRow = async (source: string) => {
    const repo = new PollersRepo(t.db);
    const row = await repo.upsertIntegration({ orgId, source, poller: 'items', enabled: true, intervalSeconds: 60 });
    await t.db`UPDATE automation_pollers SET next_poll_at = now() - interval '1 second' WHERE id = ${row.id}`;
    return { repo, row };
  };
  const stored = async (id: Id) =>
    (await t.db<{ cursor: string | null; failures: number; leasedUntil: Date | null }[]>`SELECT cursor, failures, leased_until FROM automation_pollers WHERE id = ${id}`)[0]!;

  it('a delayed tick does not poll or write back a row another tick re-claimed after its lease ran out', async () => {
    const { repo, row } = await repoAndRow('stale-claim');
    try {
      const first = (await repo.claimDue(50)).find((r) => r.id === row.id)!;
      expect(first).toBeDefined();
      expect(await repo.claimIdle(row.id)).toBe('leased');
      await t.db`UPDATE automation_pollers SET leased_until = now() - interval '1 second' WHERE id = ${row.id}`;
      const second = (await repo.claimDue(50)).find((r) => r.id === row.id)!;
      const current = await repo.renewClaim(second);
      expect(current).not.toBeNull();
      expect(await repo.renewClaim(first)).toBeNull();
      expect(await repo.finish(current!, { ok: true, cursor: 'newer', fired: 0 })).not.toBeNull();
      expect(await repo.finish(first, { ok: true, cursor: 'older', fired: 0 })).toBeNull();
      expect(await repo.finish(first, { ok: false, error: 'late failure' })).toBeNull();
      expect(await stored(row.id)).toMatchObject({ cursor: 'newer', failures: 0, leasedUntil: null });
    } finally {
      await t.db`DELETE FROM automation_pollers WHERE id = ${row.id}`;
    }
  });

  it('saving the settings during a poll keeps the poll results, and Poll now works right after', async () => {
    const { repo, row } = await repoAndRow('save-during-poll');
    try {
      const claimed = (await repo.claimDue(50)).find((r) => r.id === row.id)!;
      await repo.upsertIntegration({ orgId, source: 'save-during-poll', poller: 'items', enabled: true, intervalSeconds: 120 });
      const renewed = await repo.renewClaim(claimed);
      expect(renewed).not.toBeNull();
      await repo.upsertIntegration({ orgId, source: 'save-during-poll', poller: 'items', enabled: false, intervalSeconds: 120 });
      await repo.upsertIntegration({ orgId, source: 'save-during-poll', poller: 'items', enabled: true, intervalSeconds: 120 });
      const finished = await repo.finish(renewed!, { ok: true, cursor: 'after-save', fired: 1 });
      expect(finished).toMatchObject({ cursor: 'after-save', intervalSeconds: 120, leasedUntil: null });
      expect(await repo.claimIdle(row.id)).toMatchObject({ id: row.id });
    } finally {
      await t.db`DELETE FROM automation_pollers WHERE id = ${row.id}`;
    }
  });
});

describe('polling without a public webhook URL', () => {
  let pulls: unknown[] = [];
  let reviewer: AutomationDef;

  beforeAll(async () => {
    const res = await api<{ integration: IntegrationSummary }>('PUT', '/api/automations/integrations/github', owner.token, {
      enabled: true,
      settings: { token: 'ghp_test', webhookSecret: 'whsec', repos: [{ projectId, repo: 'acme/web' }] },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(pulls), { status: 200, headers: { 'content-type': 'application/json' } }));
    reviewer = await createAutomation({
      name: 'New PR → message',
      trigger: { kind: 'webhook', source: 'github', event: 'pull_request.opened' },
      actions: [{ kind: 'post_message', channelId, body: 'Nowy PR #{{pr.number}} ({{via}})' }],
    });
  });

  it('shows webhook status before polling is enabled', async () => {
    const list = (await api<{ integrations: IntegrationSummary[] }>('GET', '/api/automations/integrations')).body.integrations;
    const gh = list.find((i) => i.slug === 'github')!;
    expect(gh.delivery).toMatchObject({ mode: 'webhook', webhook: { configured: true }, polling: { supported: true, enabled: false } });
    expect(gh.delivery.polling.pollers.map((p) => p.id)).toEqual(['pull_requests']);
  });

  it('only admins configure polling', async () => {
    expect((await api('PUT', '/api/automations/integrations/github/polling', member.token, { enabled: true })).status).toBe(403);
    expect((await api('PUT', '/api/automations/integrations/github/polling', owner.token, { enabled: true, intervalSeconds: 10 })).status).toBe(400);
  });

  it('polls on a baseline, then fires webhook automations with the same payloads', async () => {
    pulls = [pr(1, '2026-11-20T10:00:00Z')];
    const on = await api<{ integration: IntegrationSummary }>('PUT', '/api/automations/integrations/github/polling', owner.token, { enabled: true, intervalSeconds: 120 });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.integration.delivery).toMatchObject({ mode: 'webhook+polling', polling: { enabled: true, intervalSeconds: 120 } });
    const baseline = await api<{ results: { ok: boolean; fired: number }[] }>('POST', '/api/automations/integrations/github/poll');
    expect(baseline.body.results).toEqual([expect.objectContaining({ ok: true, fired: 0 })]);

    pulls = [pr(2, '2026-11-21T10:00:00Z'), pr(1, '2026-11-20T10:00:00Z')];
    const second = await api<{ results: { fired: number }[]; integration: IntegrationSummary }>('POST', '/api/automations/integrations/github/poll');
    expect(second.body.results[0]!.fired).toBe(1);
    const status = second.body.integration.delivery.polling.pollers[0]!;
    expect(status).toMatchObject({ enabled: true, lastError: null, lastEventCount: 1 });
    expect(status.lastPolledAt).toBeTruthy();
    const runs = await runsOf(reviewer.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'succeeded', triggerKind: 'webhook', triggerEvent: 'pull_request.opened', triggerPayload: { via: 'poll', projectId } });
    expect(posted.map((p) => p.body)).toEqual(['Nowy PR #2 (poll)']);

    expect((await api<{ results: { fired: number }[] }>('POST', '/api/automations/integrations/github/poll')).body.results[0]!.fired).toBe(0);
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

  it('drops a webhook delivery of an event polling already delivered, and vice versa', async () => {
    const late = await deliverWebhook(pr(2, '2026-11-21T10:00:00Z'));
    expect(late.statusCode).toBe(202);
    expect(await runsOf(reviewer.id)).toHaveLength(1);

    const early = await deliverWebhook(pr(3, '2026-11-22T10:00:00Z'));
    expect(early.statusCode).toBe(202);
    expect(await runsOf(reviewer.id)).toHaveLength(2);
    pulls = [pr(3, '2026-11-22T10:00:00Z'), pr(2, '2026-11-21T10:00:00Z')];
    const polled = await api<{ results: { fired: number; skipped: number }[]; integration: IntegrationSummary }>('POST', '/api/automations/integrations/github/poll');
    expect(polled.body.results[0]).toMatchObject({ fired: 0, skipped: 1 });
    expect(await runsOf(reviewer.id)).toHaveLength(2);
    expect(polled.body.integration.delivery.webhook.lastAt).toBeTruthy();
  });

  it('records poll errors with backoff and shows them', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"message":"Bad credentials"}', { status: 401, headers: { 'content-type': 'application/json' } }));
    const res = await api<{ results: { ok: boolean; error: string }[]; integration: IntegrationSummary }>('POST', '/api/automations/integrations/github/poll');
    expect(res.body.results[0]).toMatchObject({ ok: false });
    expect(res.body.results[0]!.error).toContain('Bad credentials');
    const p = res.body.integration.delivery.polling.pollers[0]!;
    expect(p.failures).toBe(1);
    expect(Date.parse(p.nextPollAt!) - Date.now()).toBeGreaterThan(200_000);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(pulls), { status: 200, headers: { 'content-type': 'application/json' } }));
  });

  it('a poll trigger fires its own automation (cursor per automation)', async () => {
    const bad = await api('POST', '/api/automations', owner.token, {
      name: 'x',
      trigger: { kind: 'poll', source: 'github', event: 'pull_request.opened', intervalSeconds: 30 },
      actions: [{ kind: 'post_message', channelId, body: 'x' }],
    });
    expect(bad.status).toBe(400);
    const a = await createAutomation({
      name: 'Odpytywanie PR',
      trigger: { kind: 'poll', source: 'github', event: 'pull_request.opened', intervalSeconds: 600, filter: { 'pr.number': { $gte: 4 } } },
      actions: [{ kind: 'post_message', channelId, body: 'Polled #{{pr.number}}' }],
    });
    let detail = await api<{ poll: { intervalSeconds: number; cursor: string | null; scope: string } }>('GET', `/api/automations/${a.id}`);
    expect(detail.body.poll).toMatchObject({ intervalSeconds: 600, cursor: null, scope: 'automation' });
    expect((await api('POST', `/api/automations/${a.id}/poll`, member.token)).status).toBe(403);
    expect((await api<{ ok: boolean; fired: number }>('POST', `/api/automations/${a.id}/poll`)).body).toMatchObject({ ok: true, fired: 0 });
    pulls = [pr(5, '2026-11-24T10:00:00Z'), pr(4, '2026-11-23T12:00:00Z', 'x'), pr(1, '2026-11-23T11:00:00Z'), pr(3, '2026-11-22T10:00:00Z')];
    const fired = await api<{ fired: number }>('POST', `/api/automations/${a.id}/poll`);
    expect(fired.body.fired).toBe(2);
    const runs = await runsOf(a.id);
    expect(runs.map((r) => r.triggerKind)).toEqual(['poll', 'poll']);
    expect(
      posted
        .filter((p) => p.body.startsWith('Polled'))
        .map((p) => p.body)
        .sort(),
    ).toEqual(['Polled #4', 'Polled #5']);
    detail = await api('GET', `/api/automations/${a.id}`);
    expect(detail.body.poll.cursor).toBeTruthy();
    await api('PATCH', `/api/automations/${a.id}`, owner.token, { enabled: false });
    const [row] = await t.db<{ enabled: boolean }[]>`SELECT enabled FROM automation_pollers WHERE automation_id = ${a.id}`;
    expect(row!.enabled).toBe(false);
  });

  it('a poll that is running when its automation is turned off or edited fires nothing and keeps the stored cursor', async () => {
    const a = await createAutomation({
      name: 'Odpytywanie w trakcie zmiany',
      trigger: { kind: 'poll', source: 'github', event: 'pull_request.opened', intervalSeconds: 600 },
      actions: [{ kind: 'post_message', channelId, body: 'Changed #{{pr.number}}' }],
    });
    pulls = [pr(10, '2026-11-25T10:00:00Z')];
    expect((await api<{ ok: boolean }>('POST', `/api/automations/${a.id}/poll`)).body).toMatchObject({ ok: true });
    const pollerOf = async () => (await t.db<{ cursor: string | null; leasedUntil: Date | null }[]>`SELECT cursor, leased_until FROM automation_pollers WHERE automation_id = ${a.id}`)[0]!;
    const baseline = (await pollerOf()).cursor;
    expect(baseline).toBeTruthy();

    const during = async (change: () => Promise<unknown>) => {
      let changed = false;
      vi.stubGlobal('fetch', async () => {
        if (!changed) {
          changed = true;
          await change();
        }
        return new Response(JSON.stringify([pr(12, '2026-11-26T10:00:00Z'), pr(11, '2026-11-25T12:00:00Z')]), { status: 200, headers: { 'content-type': 'application/json' } });
      });
      posted.length = 0;
      const res = await api<{ ok: boolean; fired: number }>('POST', `/api/automations/${a.id}/poll`);
      vi.stubGlobal('fetch', async () => new Response(JSON.stringify(pulls), { status: 200, headers: { 'content-type': 'application/json' } }));
      await engine().idle();
      return res.body;
    };

    const off = await during(() => t.db`UPDATE automation_pollers SET enabled = false WHERE automation_id = ${a.id}`.then(() => t.db`UPDATE automations SET enabled = false WHERE id = ${a.id}`));
    expect(off).toMatchObject({ ok: false, fired: 0 });
    expect(posted.filter((p) => p.body.startsWith('Changed'))).toEqual([]);
    expect(await pollerOf()).toEqual({ cursor: baseline, leasedUntil: null });

    await t.db`UPDATE automation_pollers SET enabled = true WHERE automation_id = ${a.id}`;
    await t.db`UPDATE automations SET enabled = true WHERE id = ${a.id}`;
    const edited = await during(() => t.db`UPDATE automation_pollers SET poller = 'pull_request.closed', cursor = NULL WHERE automation_id = ${a.id}`);
    expect(edited).toMatchObject({ ok: false, fired: 0 });
    expect(posted.filter((p) => p.body.startsWith('Changed'))).toEqual([]);
    expect(await pollerOf()).toEqual({ cursor: null, leasedUntil: null });

    await t.db`UPDATE automation_pollers SET poller = 'pull_request.opened' WHERE automation_id = ${a.id}`;
    expect((await api<{ ok: boolean }>('POST', `/api/automations/${a.id}/poll`)).body).toMatchObject({ ok: true });
    await api('PATCH', `/api/automations/${a.id}`, owner.token, { enabled: false });
  });

  it('polls and advances the cursor when a trigger param key contains a double underscore', async () => {
    const a = await createAutomation({
      name: 'Params with __',
      trigger: { kind: 'poll', source: 'github', event: 'pull_request.opened', intervalSeconds: 600, params: { label__name: 'bug', nested: { deep__key: 1 } } },
      actions: [{ kind: 'post_message', channelId, body: 'Underscored #{{pr.number}}' }],
    });
    const cursorOf = async () => (await t.db<{ cursor: string | null; leasedUntil: Date | null }[]>`SELECT cursor, leased_until FROM automation_pollers WHERE automation_id = ${a.id}`)[0]!;
    pulls = [pr(20, '2026-11-27T10:00:00Z')];
    expect((await api<{ ok: boolean }>('POST', `/api/automations/${a.id}/poll`)).body).toMatchObject({ ok: true });
    const baseline = await cursorOf();
    expect(baseline).toMatchObject({ leasedUntil: null });
    expect(baseline.cursor).toBeTruthy();
    pulls = [pr(21, '2026-11-28T10:00:00Z'), pr(20, '2026-11-27T10:00:00Z')];
    expect((await api<{ ok: boolean; fired: number }>('POST', `/api/automations/${a.id}/poll`)).body).toMatchObject({ ok: true, fired: 1 });
    const after = await cursorOf();
    expect(after.leasedUntil).toBeNull();
    expect(after.cursor).not.toBe(baseline.cursor);
    await api('PATCH', `/api/automations/${a.id}`, owner.token, { enabled: false });
  });

  it('turning polling off keeps the cursor and stops the jobs', async () => {
    const off = await api<{ integration: IntegrationSummary }>('PUT', '/api/automations/integrations/github/polling', owner.token, { enabled: false });
    expect(off.body.integration.delivery).toMatchObject({ mode: 'webhook', polling: { enabled: false } });
    expect((await api('POST', '/api/automations/integrations/github/poll')).status).toBe(404);
    const due = await internals().polls.tick();
    expect(due.filter((d) => d.state?.source === 'github' && d.state.scope === 'integration')).toEqual([]);
  });
});
