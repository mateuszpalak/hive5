import { describe, expect, it, vi } from 'vitest';
import type { AppContext, PluginHost, WebhookRequest } from '@hive/plugin-sdk';
import pluginModule from '../0.1.1/index.ts';
import { LinearClient, LinearError } from '../0.1.1/client.ts';
import { priorityFromLinear, priorityToLinear, projectRefsFor, stateForStatus, statusFromLinear, toTaskFields } from '../0.1.1/mapping.ts';
import { linearSettingsSchema, parsePairs, parseTeams, type LinearSettings } from '../0.1.1/settings.ts';
import type { LinearAppPlugin, LinearIssueSnapshot, LinearState } from '../0.1.1/types.ts';
import { issueFromWebhook, parseLinearWebhook, signBody, verifyLinearSignature } from '../0.1.1/webhook.ts';

const STATES: LinearState[] = [
  { id: 's-triage', name: 'Triage', type: 'triage', position: 0 },
  { id: 's-backlog', name: 'Backlog', type: 'backlog', position: 1 },
  { id: 's-todo', name: 'Todo', type: 'unstarted', position: 2 },
  { id: 's-progress', name: 'In Progress', type: 'started', position: 3 },
  { id: 's-review', name: 'In Review', type: 'started', position: 4 },
  { id: 's-done', name: 'Done', type: 'completed', position: 5 },
  { id: 's-cancel', name: 'Canceled', type: 'canceled', position: 6 },
];

const settings = (over: Partial<LinearSettings> = {}): LinearSettings => linearSettingsSchema.parse({ apiKey: 'lin_api_test', team: 'ENG', ...over });

const issue = (over: Partial<LinearIssueSnapshot> = {}): LinearIssueSnapshot => ({
  id: '0b4f3b9e-1111-4c1c-9a7e-1234567890ab',
  identifier: 'ENG-12',
  title: 'Napraw logowanie',
  description: 'Opis',
  priority: 2,
  url: 'https://linear.app/acme/issue/ENG-12',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-02T10:00:00.000Z',
  archivedAt: null,
  dueDate: '2026-12-01',
  state: STATES[3]!,
  team: { id: '9d2f0a54-2222-4c1c-9a7e-1234567890ab', key: 'ENG', name: 'Engineering' },
  project: { id: 'p-1', name: 'Website' },
  labels: ['bug', 'bug', ' frontend '],
  assignee: { id: 'u1', name: 'Ala', email: 'ala@example.com' },
  ...over,
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('settings', () => {
  it('coerces strings from the settings form', () => {
    const s = linearSettingsSchema.parse({ apiKey: ' k ', team: 'ENG', pushStatus: 'false', syncIntervalMinutes: '15', initialSyncDays: '' });
    expect(s).toMatchObject({ apiKey: 'k', pushStatus: false, syncIntervalMinutes: 15, initialSyncDays: 30, projectMapping: '' });
  });

  it('requires api key and team', () => {
    expect(linearSettingsSchema.safeParse({ apiKey: '', team: 'ENG' }).success).toBe(false);
    expect(linearSettingsSchema.safeParse({ apiKey: 'x' }).success).toBe(false);
  });

  it('parses mapping pairs in several notations', () => {
    expect(parsePairs('Website => web, API -> backend\nMobile = app; # komentarz\nbroken')).toEqual([
      { from: 'Website', to: 'web' },
      { from: 'API', to: 'backend' },
      { from: 'Mobile', to: 'app' },
    ]);
  });

  it('splits team ids and keys', () => {
    expect(parseTeams('eng, 9d2f0a54-2222-4c1c-9a7e-1234567890ab')).toEqual({ ids: ['9d2f0a54-2222-4c1c-9a7e-1234567890ab'], keys: ['ENG'] });
  });
});

describe('mapping', () => {
  it('maps priorities both ways', () => {
    expect([0, 1, 2, 3, 4].map(priorityFromLinear)).toEqual(['none', 'urgent', 'high', 'medium', 'low']);
    expect(priorityToLinear('urgent')).toBe(1);
    expect(priorityToLinear('none')).toBe(0);
  });

  it('maps Linear states to Hive5 columns', () => {
    expect(STATES.map((s) => statusFromLinear(s))).toEqual(['backlog', 'backlog', 'todo', 'in_progress', 'in_review', 'done', 'done']);
    expect(statusFromLinear(null)).toBe('backlog');
    expect(statusFromLinear(STATES[6]!, 'canceled => archived')).toBe('archived');
  });

  it('picks the Linear state for a Hive5 column', () => {
    expect(stateForStatus(STATES, 'todo', 'Do zrobienia')?.id).toBe('s-todo');
    expect(stateForStatus(STATES, 'in_progress', 'W toku')?.id).toBe('s-progress');
    expect(stateForStatus(STATES, 'in_review', 'W przeglądzie')?.id).toBe('s-review');
    expect(stateForStatus(STATES, 'done', 'Gotowe')?.id).toBe('s-done');
    expect(stateForStatus(STATES, 'backlog', 'Backlog')?.id).toBe('s-backlog');
    expect(stateForStatus(STATES, 'qa', 'Canceled')?.id).toBe('s-cancel');
    expect(stateForStatus(STATES, 'qa', 'QA', 'In Review => qa')?.id).toBe('s-review');
    expect(stateForStatus(STATES, 'unknown', 'Nieznana')).toBeNull();
    expect(stateForStatus([], 'todo', 'Todo')).toBeNull();
  });

  it('resolves project references from the mapping', () => {
    const refs = projectRefsFor(issue(), { projectMapping: 'Website => web, ENG => eng-board, * => inbox', defaultProject: 'fallback' });
    expect(refs).toEqual(['web', 'eng-board', 'inbox', 'fallback']);
    expect(projectRefsFor(issue({ project: null }), { projectMapping: '', defaultProject: '' })).toEqual([]);
  });

  it('builds task fields', () => {
    const f = toTaskFields(issue(), settings({ defaultProject: 'web' }));
    expect(f).toMatchObject({
      externalId: issue().id,
      identifier: 'ENG-12',
      status: 'in_progress',
      stateName: 'In Progress',
      priority: 'high',
      labels: ['bug', 'frontend'],
      dueAt: '2026-12-01T00:00:00.000Z',
      assigneeEmail: 'ala@example.com',
      projectRefs: ['web'],
      teamKey: 'ENG',
      archived: false,
    });
  });
});

describe('webhook', () => {
  const secret = 'whsec_test';
  const body = { action: 'update', type: 'Issue', data: { id: 'i1', identifier: 'ENG-1', title: 'T' }, url: 'https://linear.app/x', webhookTimestamp: 1_000_000 };
  const raw = JSON.stringify(body);
  const req = (sig: string | undefined, rawBody = raw): WebhookRequest => ({ headers: { 'linear-signature': sig }, rawBody, body: JSON.parse(rawBody), query: {} });

  it('accepts a valid signature', () => {
    expect(verifyLinearSignature(secret, req(signBody(secret, raw)), 1_000_500)).toBe(true);
  });

  it('rejects bad, missing and stale signatures', () => {
    expect(verifyLinearSignature(secret, req(signBody('other', raw)), 1_000_500)).toBe(false);
    expect(verifyLinearSignature(secret, req(undefined), 1_000_500)).toBe(false);
    expect(verifyLinearSignature(secret, req('zz'), 1_000_500)).toBe(false);
    expect(verifyLinearSignature(secret, req(signBody(secret, raw)), 1_000_000 + 10 * 60_000)).toBe(false);
    expect(verifyLinearSignature('', req(signBody('', raw)), 1_000_500)).toBe(false);
    const tampered = raw.replace('"T"', '"X"');
    expect(verifyLinearSignature(secret, req(signBody(secret, raw), tampered), 1_000_500)).toBe(false);
  });

  it('parses events and issue snapshots', () => {
    const parsed = parseLinearWebhook(body)!;
    expect(parsed.event).toBe('issue.updated');
    expect(parseLinearWebhook({ action: 'create', type: 'IssueLabel', data: {} })!.event).toBe('issue_label.created');
    expect(parseLinearWebhook({ nope: true })).toBeNull();
    const snap = issueFromWebhook(
      parseLinearWebhook({
        action: 'create',
        type: 'Issue',
        data: {
          id: 'i2',
          number: 7,
          team: { id: 't1', key: 'ENG', name: 'Eng' },
          title: 'Nowe',
          priority: 1,
          state: { id: 's1', name: 'Todo', type: 'unstarted', color: '#fff' },
          labels: [{ id: 'l1', name: 'bug' }],
          assignee: { id: 'u1', name: 'Ala' },
        },
        url: 'https://linear.app/acme/issue/ENG-7',
      })!,
    )!;
    expect(snap).toMatchObject({ id: 'i2', identifier: 'ENG-7', title: 'Nowe', priority: 1, labels: ['bug'], state: { type: 'unstarted' }, url: 'https://linear.app/acme/issue/ENG-7' });
    expect(snap.assignee).toEqual({ id: 'u1', name: 'Ala', email: null });
    expect(issueFromWebhook(parseLinearWebhook({ action: 'create', type: 'Comment', data: { id: 'c' } })!)).toBeNull();
  });
});

describe('LinearClient', () => {
  it('sends the api key and team filter', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => jsonResponse({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }));
    const client = new LinearClient('lin_api_abc', fetchMock as unknown as typeof fetch);
    await client.listIssues('ENG', { updatedSince: '2026-11-01T00:00:00.000Z' });
    const init = fetchMock.mock.calls[0]![1]!;
    expect((init.headers as Record<string, string>)['authorization']).toBe('lin_api_abc');
    const sent = JSON.parse(init.body as string) as { variables: { filter: unknown; first: number } };
    expect(sent.variables.filter).toEqual({ team: { key: { in: ['ENG'] } }, updatedAt: { gt: '2026-11-01T00:00:00.000Z' } });
    expect(new LinearClient('lin_oauth_x', fetchMock as unknown as typeof fetch).authorizationHeader()).toBe('Bearer lin_oauth_x');
  });

  it('maps errors', async () => {
    const c = (res: Response) => new LinearClient('k', (async () => res) as unknown as typeof fetch);
    await expect(c(jsonResponse({}, 401)).viewer()).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(c(jsonResponse({ errors: [{ message: 'x', extensions: { code: 'RATELIMITED' } }] }, 400)).viewer()).rejects.toMatchObject({ code: 'ratelimited' });
    await expect(c(jsonResponse({ errors: [{ message: 'Entity not found' }] })).viewer()).rejects.toBeInstanceOf(LinearError);
    expect(await c(jsonResponse({ errors: [{ message: 'Entity not found: Issue' }] })).getIssue('ENG-1')).toBeNull();
    const offline = new LinearClient('k', (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch);
    await expect(offline.viewer()).rejects.toMatchObject({ code: 'network' });
  });
});

describe('plugin', () => {
  const host = { manifest: {} as never, dir: '', dataDir: '', hiveDataDir: '', baseUrl: 'http://x', log: { debug() {}, info() {}, warn() {}, error() {} } } satisfies PluginHost;

  async function create(): Promise<LinearAppPlugin> {
    if (pluginModule.kind !== 'app') throw new Error('expected app plugin');
    return (await pluginModule.create(host)) as LinearAppPlugin;
  }

  function ctxWith(fetchImpl: typeof fetch): AppContext<LinearSettings> {
    return { orgId: 'o', settings: settings(), log: host.log, kv: { get: async () => undefined, set: async () => {}, delete: async () => {} }, fetch: fetchImpl, emit: async () => {} };
  }

  it('exposes tools, actions and the taskSync extension', async () => {
    const p = await create();
    expect(p.slug).toBe('linear');
    expect(p.taskSync.version).toBe(1);
    expect(Object.keys(p.actions ?? {})).toEqual(['linear.update', 'linear.comment', 'linear.create_issue']);
    const tools = p.tools!(ctxWith(fetch));
    expect(tools.map((t) => t.name)).toEqual(['linear_get_issue', 'linear_search_issues', 'linear_update_issue', 'linear_comment']);
    expect(tools.find((t) => t.name === 'linear_get_issue')!.readOnly).toBe(true);
  });

  it('pushes a column change as a Linear state (states cached)', async () => {
    const p = await create();
    const bodies: { query: string; variables: Record<string, unknown> }[] = [];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(init!.body as string) as { query: string; variables: Record<string, unknown> };
      bodies.push(b);
      if (b.query.includes('HiveTeamStates')) return jsonResponse({ data: { team: { states: { nodes: STATES } } } });
      if (b.query.includes('HiveIssueUpdate')) return jsonResponse({ data: { issueUpdate: { success: true, issue: { ...issue(), labels: { nodes: [] } } } } });
      return jsonResponse({ errors: [{ message: 'unexpected' }] });
    }) as unknown as typeof fetch;
    const ctx = ctxWith(fetchImpl);
    const teamId = issue().team!.id;
    const state = await p.taskSync.setIssueStatus(ctx, { issueId: 'i1', teamId, status: 'in_review', columnName: 'W przeglądzie' });
    expect(state?.id).toBe('s-review');
    await p.taskSync.setIssueStatus(ctx, { issueId: 'i1', teamId, status: 'done', columnName: 'Gotowe' });
    expect(bodies.filter((b) => b.query.includes('HiveTeamStates'))).toHaveLength(1);
    expect(bodies.filter((b) => b.query.includes('HiveIssueUpdate')).map((b) => b.variables['input'])).toEqual([{ stateId: 's-review' }, { stateId: 's-done' }]);
    expect(await p.taskSync.setIssueStatus(ctx, { issueId: 'i1', teamId, status: 'custom', columnName: 'Coś' })).toBeNull();
  });

  it('lists the projects of the configured teams, page by page', async () => {
    const p = await create();
    const seen: Record<string, unknown>[] = [];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(init!.body as string) as { variables: Record<string, unknown> };
      seen.push(b.variables);
      const first = b.variables['after'] === null;
      const nodes = first ? [{ id: 'a', name: 'App', status: { type: 'started' } }] : [{ id: 'b', name: 'Web', status: null }];
      return jsonResponse({ data: { projects: { nodes, pageInfo: { hasNextPage: first, endCursor: first ? 'c1' : null } } } });
    }) as unknown as typeof fetch;
    expect(await p.taskSync.listProjects(ctxWith(fetchImpl))).toEqual([
      { id: 'a', name: 'App', status: 'started' },
      { id: 'b', name: 'Web', status: null },
    ]);
    expect(seen.map((v) => v['after'])).toEqual([null, 'c1']);
    expect(seen[0]!['filter']).toEqual({ accessibleTeams: { some: { or: [{ key: { in: ['ENG'] } }] } } });
  });

  it('linear_update_issue resolves the state by name and reports errors as tool errors', async () => {
    const p = await create();
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(init!.body as string) as { query: string; variables: Record<string, unknown> };
      if (b.query.includes('HiveIssue(')) return jsonResponse({ data: { issue: { ...issue(), labels: { nodes: [] } } } });
      if (b.query.includes('HiveTeamStates')) return jsonResponse({ data: { team: { states: { nodes: STATES } } } });
      if (b.query.includes('HiveIssueUpdate')) {
        expect(b.variables['input']).toEqual({ stateId: 's-done', priority: 1 });
        return jsonResponse({ data: { issueUpdate: { success: true, issue: { ...issue({ state: STATES[5]! }), labels: { nodes: [] } } } } });
      }
      return jsonResponse({ errors: [{ message: 'unexpected' }] });
    }) as unknown as typeof fetch;
    const tool = p.tools!(ctxWith(fetchImpl)).find((t) => t.name === 'linear_update_issue')!;
    const ok = await tool.handler(tool.inputSchema.parse({ id: 'ENG-12', state: 'done', priority: 'urgent' }), { orgId: 'o', actingUserId: 'u' });
    expect(ok.isError).toBeFalsy();
    expect((ok.content as { state: string }).state).toBe('Done');
    const bad = await tool.handler(tool.inputSchema.parse({ id: 'ENG-12', state: 'Nope' }), { orgId: 'o', actingUserId: 'u' });
    expect(bad.isError).toBe(true);
    expect(String(bad.content)).toMatch(/Unknown state/);
  });

  it('turns webhooks into integration events', async () => {
    const p = await create();
    const raw = JSON.stringify({ action: 'remove', type: 'Issue', data: { id: 'i1', identifier: 'ENG-1', title: 'T' }, url: null });
    const events = await p.webhook!.handle(ctxWith(fetch), { headers: {}, rawBody: raw, body: JSON.parse(raw), query: {} });
    expect(events).toEqual([expect.objectContaining({ event: 'issue.removed', payload: expect.objectContaining({ issue: expect.objectContaining({ identifier: 'ENG-1' }) }) })]);
  });
});
