import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { InstalledItem, MarketplaceService, Task, TaskActivity, TaskBoard, TaskColumn, TaskComment } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { ModuleContext } from '../../sdk.ts';
import { createLinearBridge } from './bridge.ts';
import { resolveStatus } from './plugin.ts';

const TEAM_ID = '9d2f0a54-2222-4c1c-9a7e-1234567890ab';
const SECRET = 'whsec_linear_test';
const STATES = [
  { id: 's-backlog', name: 'Backlog', type: 'backlog', position: 0 },
  { id: 's-todo', name: 'Todo', type: 'unstarted', position: 1 },
  { id: 's-progress', name: 'In Progress', type: 'started', position: 2 },
  { id: 's-review', name: 'In Review', type: 'started', position: 3 },
  { id: 's-done', name: 'Done', type: 'completed', position: 4 },
];

interface RawIssue {
  id: string;
  identifier: string;
  title: string;
  description: string;
  priority: number;
  url: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  dueDate: string | null;
  state: (typeof STATES)[number];
  team: { id: string; key: string; name: string };
  project: { id: string; name: string } | null;
  labels: { nodes: { id: string; name: string }[] };
  assignee: { id: string; name: string; email: string } | null;
}

const issues = new Map<string, RawIssue>();
const updates: { id: string; input: Record<string, unknown> }[] = [];

const DAY_MS = 86_400_000;
const FIXTURE_START = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) - 20 * DAY_MS;
const at = (days: number): string => new Date(FIXTURE_START + days * DAY_MS + 10 * 3_600_000).toISOString();

function makeIssue(n: number, over: Partial<RawIssue> = {}): RawIssue {
  return {
    id: randomUUID(),
    identifier: `ENG-${n}`,
    title: `Issue ${n}`,
    description: `Description ${n}`,
    priority: 3,
    url: `https://linear.app/acme/issue/ENG-${n}`,
    createdAt: at(0),
    updatedAt: at(n),
    archivedAt: null,
    dueDate: null,
    state: STATES[1]!,
    team: { id: TEAM_ID, key: 'ENG', name: 'Engineering' },
    project: null,
    labels: { nodes: [] },
    assignee: null,
    ...over,
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fakeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  if (!String(url).startsWith('https://api.linear.app/')) throw new Error(`unexpected fetch ${String(url)}`);
  const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
  if (query.includes('HiveIssues')) {
    const since = (variables['filter'] as { updatedAt?: { gt: string } }).updatedAt?.gt ?? '';
    const nodes = [...issues.values()].filter((i) => i.updatedAt > since).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return json({ data: { issues: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } });
  }
  if (query.includes('HiveIssue(')) {
    const id = variables['id'] as string;
    const hit = issues.get(id) ?? [...issues.values()].find((i) => i.identifier === id) ?? null;
    return json({ data: { issue: hit } });
  }
  if (query.includes('HiveProjects')) {
    if (linearDown) return json({ errors: [{ message: 'boom' }] });
    const nodes = [
      { id: 'lp-old', name: 'Archive', status: { type: 'completed' } },
      { id: 'lp-1', name: 'Website', status: { type: 'started' } },
    ];
    return json({ data: { projects: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } });
  }
  if (query.includes('HiveTeamStates')) return json({ data: { team: { states: { nodes: STATES } } } });
  if (query.includes('HiveIssueUpdate')) {
    const id = variables['id'] as string;
    const input = variables['input'] as Record<string, unknown>;
    updates.push({ id, input });
    const issue = issues.get(id)!;
    const state = STATES.find((s) => s.id === input['stateId']) ?? issue.state;
    const next = { ...issue, state, updatedAt: new Date().toISOString() };
    issues.set(id, next);
    return json({ data: { issueUpdate: { success: true, issue: next } } });
  }
  return json({ errors: [{ message: `unexpected query ${query.slice(0, 40)}` }] });
});

let t: TestApp;
let token: string;
let orgId: string;
let webId: string;
let apiId: string;
let ownerEmail: string;
let installed = true;
let linearDown = false;
let pluginVersion = '0.1.1';
let settings: Record<string, unknown> = {};

const api = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  t.app.inject({ method, url: `/api/tasks${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });

async function tasksOf(projectId: string): Promise<Task[]> {
  return ((await api('GET', `/projects/${projectId}/board`)).json() as { tasks: Task[] }).tasks;
}

function webhook(body: unknown, opts: { secret?: string; org?: string | null } = {}) {
  const raw = JSON.stringify(body);
  const sig = createHmac('sha256', opts.secret ?? SECRET)
    .update(raw)
    .digest('hex');
  const org = opts.org === undefined ? orgId : opts.org;
  return t.app.inject({
    method: 'POST',
    url: `/api/plugins/linear/webhook${org ? `?org=${org}` : ''}`,
    headers: { 'content-type': 'application/json', 'linear-signature': sig },
    payload: raw,
  });
}

beforeAll(async () => {
  vi.stubGlobal('fetch', fakeFetch);
  t = await createTestApp({ modules: ['tasks', 'integrations-linear'] });
  const login = await t.login('ala@example.com', 'Ala');
  token = login.token;
  ownerEmail = login.user.email;
  const me = (await t.app.inject({ method: 'GET', url: '/api/me', headers: t.bearer(token) })).json() as { orgs: { id: string }[] };
  orgId = me.orgs[0]!.id;
  const mk = async (name: string, s: Record<string, unknown> = {}) =>
    ((await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(token), payload: { name, settings: s } })).json() as { project: { id: string } }).project.id;
  webId = await mk('Web');
  apiId = await mk('Api', { linearTeamId: 'OPS' });
  settings = { apiKey: 'lin_api_test', team: 'ENG', projectMapping: 'Website => web', defaultProject: 'api', webhookSecret: SECRET, pushStatus: true, syncIntervalMinutes: 5 };

  const fakeMarketplace = {
    list: async () => [],
    install: async () => {
      throw new Error('n/a');
    },
    uninstall: async () => {},
    getInstalled: async () => [],
    getInstalledItem: async ({ slug, orgId: o }: { slug: string; orgId: string }): Promise<InstalledItem | null> =>
      slug === 'linear' && installed && o === orgId
        ? {
            installation: { id: randomUUID(), orgId, kind: 'app', slug: 'linear', version: pluginVersion, enabled: true, settings: {}, installedBy: login.user.id, installedAt: '', updatedAt: '' },
            manifest: {},
            dir: '',
          }
        : null,
    getAppSettings: async () => settings,
  };
  t.services.provide('marketplace', fakeMarketplace as unknown as MarketplaceService);
});

afterAll(async () => {
  await t.close();
  vi.unstubAllGlobals();
});

describe('resolveStatus', () => {
  const cols = (keys: [string, string, boolean?][]): TaskColumn[] =>
    keys.map(([key, name, isDone], i) => ({ id: key, projectId: 'p', boardId: 'b', key, name, color: null, position: i, isDone: isDone ?? false }));
  it('prefers the suggested key, then the column name, then done/first column', () => {
    const c = cols([
      ['inbox', 'Inbox'],
      ['qa', 'QA'],
      ['shipped', 'Shipped', true],
    ]);
    expect(resolveStatus(c, { status: 'qa', stateName: 'x' })).toBe('qa');
    expect(resolveStatus(c, { status: 'in_review', stateName: 'QA' })).toBe('qa');
    expect(resolveStatus(c, { status: 'done', stateName: 'Done' })).toBe('shipped');
    expect(resolveStatus(c, { status: 'todo', stateName: 'Todo' })).toBe('inbox');
  });
});

describe('linear sync', () => {
  it('reports status', async () => {
    installed = false;
    let s = ((await api('GET', '/linear/status')).json() as { status: { installed: boolean; webhookUrl: string } }).status;
    expect(s.installed).toBe(false);
    expect(s.webhookUrl).toBe(`http://localhost:3560/api/plugins/linear/webhook?org=${orgId}`);
    installed = true;
    s = ((await api('GET', '/linear/status')).json() as { status: { installed: boolean; configured: boolean; webhookConfigured: boolean } }).status as never;
    expect(s).toMatchObject({ installed: true, configured: true, webhookConfigured: true });
  });

  it('an app without settings needs a setup and names the missing fields as the form does', async () => {
    const saved = settings;
    settings = {};
    const { status } = (await api('GET', '/linear/status')).json() as { status: Record<string, unknown> };
    expect(status).toMatchObject({ installed: true, configured: false, setupNeeded: true, error: 'Complete the Linear settings: Linear API key, Team' });
    settings = saved;
    expect((await api('GET', '/linear/status')).json()).toMatchObject({ status: { setupNeeded: false, error: null, lastError: null } });
  });

  it('pulls issues into mapped projects', async () => {
    const a = makeIssue(1, {
      project: { id: 'lp-1', name: 'Website' },
      state: STATES[2]!,
      priority: 1,
      labels: { nodes: [{ id: 'l', name: 'bug' }] },
      assignee: { id: 'u', name: 'Ala', email: ownerEmail },
    });
    const b = makeIssue(2);
    const c = makeIssue(3, { archivedAt: at(3) });
    for (const i of [a, b, c]) issues.set(i.id, i);

    const res = await api('POST', '/linear/sync');
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { result: { created: number; skipped: number } }).result).toMatchObject({ created: 2, skipped: 1, error: null });

    const [web] = await tasksOf(webId);
    expect(web).toMatchObject({
      title: 'Issue 1',
      status: 'in_progress',
      priority: 'urgent',
      labels: ['bug'],
      source: { kind: 'linear', externalId: a.id, url: a.url },
      assignee: { kind: 'user' },
    });
    expect(web!.context['linear']).toMatchObject({ identifier: 'ENG-1', stateId: 's-progress', teamId: TEAM_ID });
    const apiTasks = await tasksOf(apiId);
    expect(apiTasks.map((x) => [x.title, x.status])).toEqual([['Issue 2', 'todo']]);

    const again = (await api('POST', '/linear/sync')).json() as { result: { created: number; updated: number } };
    expect(again.result).toMatchObject({ created: 0, updated: 0 });
  });

  it('pushes Hive5 status changes to Linear and does not echo them back', async () => {
    const [task] = await tasksOf(webId);
    const res = await api('POST', `/${task!.id}/move`, { status: 'in_review', index: 0 });
    expect(res.statusCode).toBe(200);
    await t.bus.idle();
    expect(updates).toEqual([{ id: task!.source.externalId, input: { stateId: 's-review' } }]);
    const fresh = (await api('GET', `/${task!.id}`)).json() as { task: Task; activity: TaskActivity[] };
    expect(fresh.task.context['linear']).toMatchObject({ stateId: 's-review', stateName: 'In Review' });
    expect(fresh.activity.map((x) => x.kind)).toContain('linear_pushed');

    await api('POST', '/linear/sync');
    await t.bus.idle();
    expect(updates).toHaveLength(1);
    expect(((await api('GET', `/${task!.id}`)).json() as { task: Task }).task.status).toBe('in_review');
  });

  it('applies verified webhooks (issue update, comment, removal)', async () => {
    const [task] = await tasksOf(apiId);
    const issue = issues.get(task!.source.externalId!)!;
    issues.set(issue.id, { ...issue, title: 'Changed title', state: STATES[4]!, updatedAt: at(9) });
    const body = { action: 'update', type: 'Issue', data: { id: issue.id, identifier: issue.identifier }, url: issue.url, webhookTimestamp: Date.now() };

    expect((await webhook(body, { secret: 'wrong' })).statusCode).toBe(401);
    expect((await webhook(body, { org: randomUUID() })).statusCode).toBe(401);
    const ok = await webhook(body);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, event: 'issue.updated', result: 'updated' });
    const updated = ((await api('GET', `/${task!.id}`)).json() as { task: Task }).task;
    expect(updated).toMatchObject({ title: 'Changed title', status: 'done' });

    const commentId = randomUUID();
    const comment = { action: 'create', type: 'Comment', data: { id: commentId, issueId: issue.id, body: 'Comment from Linear', user: { name: 'Ola' } }, webhookTimestamp: Date.now() };
    expect((await webhook(comment)).json()).toMatchObject({ result: 'commented' });
    expect((await webhook(comment)).json()).toEqual({ ok: true, duplicate: true });
    expect((await webhook({ ...comment, webhookTimestamp: Date.now() + 1 })).json()).toMatchObject({ result: 'skipped' });
    const { comments } = (await api('GET', `/${task!.id}/comments`)).json() as { comments: TaskComment[] };
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ body: 'Comment from Linear', author: { kind: 'system' }, metadata: { source: 'linear', author: 'Ola' } });

    const removed = await webhook({ action: 'remove', type: 'Issue', data: { id: issue.id }, webhookTimestamp: Date.now() });
    expect(removed.json()).toMatchObject({ result: 'removed' });
    const after = (await api('GET', `/${task!.id}`)).json() as { task: Task; activity: TaskActivity[] };
    expect(after.task.context['linear']).toMatchObject({ removed: true });
    expect(after.activity.map((a) => a.kind)).toContain('linear_removed');
  });

  it('rejects stale webhooks and requires a secret', async () => {
    const body = { action: 'update', type: 'Issue', data: { id: randomUUID() }, webhookTimestamp: Date.now() - 60 * 60_000 };
    expect((await webhook(body)).statusCode).toBe(401);
    const prev = settings;
    settings = { ...settings, webhookSecret: '' };
    expect((await webhook({ ...body, webhookTimestamp: Date.now() })).statusCode).toBe(401);
    settings = prev;
  });

  it('applies events delivered through the marketplace endpoint', async () => {
    const n = makeIssue(4, { project: { id: 'lp-1', name: 'Website' } });
    issues.set(n.id, n);
    await t.bus.emit('integration.event' as never, { orgId, app: 'linear', event: 'issue.created', payload: { action: 'create', type: 'Issue', url: n.url, data: { id: n.id } } } as never);
    await t.bus.idle();
    expect((await tasksOf(webId)).map((x) => x.title)).toContain('Issue 4');
  });

  it('does not re-create tasks deleted in Hive5', async () => {
    const victim = (await tasksOf(webId)).find((x) => x.title === 'Issue 4')!;
    expect((await api('DELETE', `/${victim.id}`)).statusCode).toBe(204);
    const issue = issues.get(victim.source.externalId!)!;
    issues.set(issue.id, { ...issue, updatedAt: at(40) });
    await api('POST', '/linear/sync');
    expect((await tasksOf(webId)).map((x) => x.title)).not.toContain('Issue 4');
  });

  it('runs scheduled pulls only when an org is due', async () => {
    const ctx = { db: t.db, bus: t.bus, services: t.services, plugins: t.plugins, log: t.log, config: t.config, appFetch: globalThis.fetch } as unknown as ModuleContext;
    const bridge = createLinearBridge(ctx);
    const pulls = () => fakeFetch.mock.calls.filter(([, init]) => String(init?.body).includes('HiveIssues')).length;
    const before = pulls();
    await bridge.tick();
    expect(pulls()).toBe(before);
    await t.db`UPDATE plugin_kv SET value = jsonb_set(value, '{lastSyncAt}', '"2020-01-01T00:00:00.000Z"') WHERE plugin = 'linear' AND key = 'tasks.syncStatus'`;
    await bridge.tick();
    expect(pulls()).toBe(before + 1);
    settings = { ...settings, syncIntervalMinutes: 0 };
    await t.db`UPDATE plugin_kv SET value = jsonb_set(value, '{lastSyncAt}', '"2020-01-01T00:00:00.000Z"') WHERE plugin = 'linear' AND key = 'tasks.syncStatus'`;
    await bridge.tick();
    expect(pulls()).toBe(before + 1);
  });
});

describe('Linear team → board (PLQ-456, D36)', () => {
  const PAY_TEAM = { id: randomUUID(), key: 'PAY', name: 'Payments' };
  const QA_TEAM = { id: randomUUID(), key: 'QA', name: 'Quality' };
  let payBoard: TaskBoard;
  const taskOf = async (externalId: string) => {
    const res = (await api('GET', `/projects/${webId}/tasks?limit=500`)).json() as { tasks: Task[] };
    return res.tasks.find((x) => x.source.externalId === externalId);
  };

  it('stores a Linear team per board, unique inside the project', async () => {
    const created = await api('POST', `/projects/${webId}/boards`, { name: 'Płatności', linearTeam: 'PAY' });
    expect(created.statusCode, created.body).toBe(201);
    payBoard = (created.json() as { board: TaskBoard }).board;
    expect(payBoard.linearTeam).toBe('PAY');
    const dup = await api('POST', `/projects/${webId}/boards`, { name: 'Other', linearTeam: 'pay' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: { message: expect.stringContaining('Linear team') } });
    expect((await api('POST', `/projects/${webId}/boards`, { name: 'Bad', linearTeam: 'a b' })).statusCode).toBe(400);
    const other = await api('POST', `/projects/${apiId}/boards`, { name: 'Płatności API', linearTeam: 'QA' });
    expect(other.statusCode, other.body).toBe(201);
    const unlinked = await api('PATCH', `/projects/${apiId}/boards/${(other.json() as { board: TaskBoard }).board.id}`, { linearTeam: null });
    expect((unlinked.json() as { board: TaskBoard }).board.linearTeam).toBeNull();
  });

  it('pulls an issue onto the board of its team, before defaultProject', async () => {
    const issue = makeIssue(5, { team: PAY_TEAM, state: STATES[2]!, updatedAt: at(42) });
    issues.set(issue.id, issue);
    const res = (await api('POST', '/linear/sync')).json() as { result: { created: number } };
    expect(res.result.created).toBeGreaterThanOrEqual(1);
    const task = await taskOf(issue.id);
    expect(task).toMatchObject({ projectId: webId, boardId: payBoard.id, status: 'in_progress' });
  });

  it('moves the task when the issue moves to another team linked in the same project', async () => {
    const qa = await api('POST', `/projects/${webId}/boards`, { name: 'QA', linearTeam: QA_TEAM.key });
    const qaBoard = (qa.json() as { board: TaskBoard }).board;
    const issue = [...issues.values()].find((i) => i.identifier === 'ENG-5')!;
    issues.set(issue.id, { ...issue, team: QA_TEAM, updatedAt: at(43) });
    await api('POST', '/linear/sync');
    const task = (await taskOf(issue.id))!;
    expect(task.boardId).toBe(qaBoard.id);
    expect(task.status).toBe('in_progress');
    const detail = (await api('GET', `/${task.id}`)).json() as { activity: TaskActivity[] };
    expect(detail.activity.map((a) => a.kind)).toContain('board_changed');
  });

  it('pushes status from the task board columns to the issue team', async () => {
    const issue = [...issues.values()].find((i) => i.identifier === 'ENG-5')!;
    const task = (await taskOf(issue.id))!;
    const before = updates.length;
    expect((await api('POST', `/${task.id}/move`, { status: 'done', index: 0 })).statusCode).toBe(200);
    await t.bus.idle();
    const pushed = updates.slice(before);
    expect(pushed.length).toBeGreaterThan(0);
    expect(pushed.every((u) => u.id === issue.id && u.input['stateId'] === 's-done')).toBe(true);
  });

  it('a label decides the project and board, and a label maps to a repository', async () => {
    const prev = settings;
    settings = { ...settings, projectMapping: 'Website => web, etykieta:Płatności => web/platnosci', repoMapping: 'backend => api-svc' };
    try {
      const repo = await t.app.inject({
        method: 'POST',
        url: `/api/projects/${webId}/repos`,
        headers: t.bearer(token),
        payload: { name: 'API', slug: 'api-svc', role: 'service', sourceKind: 'github', source: 'acme/api-svc' },
      });
      expect(repo.statusCode, repo.body).toBe(201);
      const repoId = (repo.json() as { repo: { id: string } }).repo.id;
      const issue = makeIssue(6, {
        team: { id: randomUUID(), key: 'OPS', name: 'Ops' },
        labels: {
          nodes: [
            { id: 'l1', name: 'Płatności' },
            { id: 'l2', name: 'backend' },
          ],
        },
        updatedAt: at(44),
      });
      issues.set(issue.id, issue);
      await api('POST', '/linear/sync');
      const task = await taskOf(issue.id);
      expect(task).toMatchObject({ projectId: webId, boardId: payBoard.id, repoId });
      expect((await api('PATCH', `/${task!.id}`, { repoId: null })).statusCode).toBe(200);
      issues.set(issue.id, { ...issue, title: 'Changed title', updatedAt: at(45) });
      await api('POST', '/linear/sync');
      expect(await taskOf(issue.id)).toMatchObject({ title: 'Changed title', repoId: null });
    } finally {
      settings = prev;
    }
  });
});

describe('integrations-linear switched off in the org (D86, D97)', () => {
  const toggle = async (enabled: boolean) => {
    const res = await t.app.inject({ method: 'PUT', url: `/api/orgs/${orgId}/modules/integrations-linear`, headers: t.bearer(token), payload: { enabled } });
    expect(res.statusCode, res.body).toBe(200);
  };

  it('answers module_off, ignores webhooks and events, pushes nothing, and keeps the tasks', async () => {
    const before = (await tasksOf(webId)).length;
    await toggle(false);
    try {
      for (const res of [await api('GET', '/linear/status'), await api('POST', '/linear/sync')]) {
        expect(res.statusCode).toBe(404);
        expect((res.json() as { error: { code: string } }).error.code).toBe('module_off');
      }
      const issue = makeIssue(7, { updatedAt: at(73) });
      issues.set(issue.id, issue);
      const hook = await webhook({ action: 'create', type: 'Issue', url: issue.url, data: { id: issue.id }, webhookTimestamp: Date.now() });
      expect(hook.statusCode).toBe(404);
      expect((hook.json() as { error: { code: string } }).error.code).toBe('module_off');
      await t.bus.emit('integration.event' as never, { orgId, app: 'linear', event: 'issue.created', payload: { action: 'create', type: 'Issue', url: issue.url, data: { id: issue.id } } } as never);
      await t.bus.idle();
      const linked = (await tasksOf(webId)).find((x) => x.source.kind === 'linear');
      const pushed = updates.length;
      expect((await api('POST', `/${linked!.id}/move`, { status: 'done', index: 0 })).statusCode).toBe(200);
      await t.bus.idle();
      expect(updates).toHaveLength(pushed);
      expect((await tasksOf(webId)).length).toBe(before);
    } finally {
      await toggle(true);
    }
    expect((await api('GET', '/linear/status')).statusCode).toBe(200);
  });
});

describe('chosen Linear projects (PLQ-989, D234)', () => {
  const choose = async (projectId: string, linearProjectIds: string[]) => {
    const res = await t.app.inject({ method: 'PATCH', url: `/api/projects/${projectId}`, headers: t.bearer(token), payload: { settings: { linearProjectIds } } });
    expect(res.statusCode, res.body).toBe(200);
  };
  const titles = async (projectId: string) => (await tasksOf(projectId)).map((x) => x.title).filter((title) => title.startsWith('Pick'));

  it('lists the projects of the team, the closed ones last, and explains why it cannot', async () => {
    const list = async () => (await api('GET', '/linear/projects')).json() as { projects: { id: string; closed: boolean }[]; problem: string | null };
    expect(await list()).toMatchObject({
      problem: null,
      projects: [
        { id: 'lp-1', closed: false },
        { id: 'lp-old', closed: true },
      ],
    });
    linearDown = true;
    expect(await list()).toMatchObject({ problem: 'failed', projects: [] });
    linearDown = false;
    pluginVersion = '0.1.0';
    expect(await list()).toMatchObject({ problem: 'outdated' });
    pluginVersion = '0.1.1';
    installed = false;
    expect(await list()).toMatchObject({ problem: 'not_connected' });
    installed = true;
  });

  it('hides tasks of projects that are not chosen, brings the chosen ones and shows them again', async () => {
    const project = (id: string) => ({ id, name: id });
    const one = makeIssue(101, { title: 'Pick one', updatedAt: at(1), project: project('lp-a') });
    const two = makeIssue(102, { title: 'Pick two', updatedAt: at(1), project: project('lp-b') });
    const none = makeIssue(103, { title: 'Pick none', updatedAt: at(1) });
    settings = { ...settings, projectMapping: '', defaultProject: 'api' };
    await choose(apiId, ['lp-a']);
    await vi.waitFor(async () => expect(await titles(apiId)).toEqual([]));
    for (const i of [one, two, none]) issues.set(i.id, i);

    await choose(apiId, ['lp-a', 'lp-b']);
    await vi.waitFor(async () => expect((await titles(apiId)).sort()).toEqual(['Pick one', 'Pick two']));
    const kept = (await tasksOf(apiId)).find((x) => x.title === 'Pick two')!;
    expect(kept.context['linear']).toMatchObject({ projectId: 'lp-b', projectName: 'lp-b' });

    await choose(apiId, ['lp-a', 'none']);
    await vi.waitFor(async () => expect((await titles(apiId)).sort()).toEqual(['Pick none', 'Pick one']));
    const direct = (await api('GET', `/${kept.id}`)).json() as { task: Task };
    expect(direct.task).toMatchObject({ id: kept.id, hidden: true });

    await choose(apiId, []);
    await vi.waitFor(async () => expect((await titles(apiId)).sort()).toEqual(['Pick none', 'Pick one', 'Pick two']));
    expect((await tasksOf(apiId)).find((x) => x.title === 'Pick two')!.id).toBe(kept.id);
  });

  it('hides a task when its issue moves to a project that is not chosen', async () => {
    await choose(apiId, ['lp-a']);
    await vi.waitFor(async () => expect(await titles(apiId)).toEqual(['Pick one']));
    const one = [...issues.values()].find((i) => i.title === 'Pick one')!;
    issues.set(one.id, { ...one, project: { id: 'lp-b', name: 'lp-b' }, updatedAt: at(400) });
    await vi.waitFor(async () => {
      await api('POST', '/linear/sync');
      expect(await titles(apiId)).toEqual([]);
    });
    await choose(apiId, []);
    await t.bus.idle();
  });
});
