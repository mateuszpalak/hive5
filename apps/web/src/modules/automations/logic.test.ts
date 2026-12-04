import { describe, expect, it } from 'vitest';
import type { ProjectRepo } from '@hive/contracts';
import { buildSettingsPatch, githubRepoRows, legacySentryRows, sentryMappingRows } from './integration-logic';
import {
  TEMPLATES,
  describeAction,
  describeCron,
  describeInterval,
  describeTrigger,
  draftFromAutomation,
  draftToInput,
  draftTrigger,
  duration,
  emptyAction,
  emptyDraft,
  filterToRows,
  parseFilterJson,
  rowsToFilter,
  timeAgo,
  validateDraft,
  variablesFor,
  type Draft,
} from './logic';
import type { AutomationDef, AutomationOptions } from './types';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const CHANNEL = '22222222-2222-4222-8222-222222222222';

const options: AutomationOptions = {
  agents: [],
  workflows: [],
  channels: [],
  members: [],
  apps: [{ slug: 'sentry', name: 'Sentry', icon: null, events: [{ event: 'issue.created', label: 'Nowy błąd (issue)', variables: ['issue.id', 'issue.title'] }] }],
  events: [{ event: 'task.created', label: 'Utworzono zadanie', variables: ['task.title'] }],
  variables: ['automation.name', 'date'],
};

describe('descriptions', () => {
  it('describes schedules in Polish', () => {
    expect(describeTrigger({ kind: 'schedule', cron: '0 9 * * 1-5', preset: { type: 'weekdays', time: '09:00' } })).toBe('W dni robocze o 09:00');
    expect(describeTrigger({ kind: 'schedule', cron: '* * * * *', preset: { type: 'interval', minutes: 120 } })).toBe('Co 2 godziny');
    expect(describeInterval(15)).toBe('co 15 minut');
    expect(describeInterval(22)).toBe('co 22 minuty');
    expect(describeInterval(1440)).toBe('codziennie');
    expect(describeCron('30 8 * * 3')).toBe('w każdą środę o 08:30');
    expect(describeCron('0 9 * * *')).toBe('codziennie o 09:00');
    expect(describeCron('*/5 * * * *')).toBe('co 5 minut');
    expect(describeCron('0 0 1 * *')).toBe('cron: 0 0 1 * *');
  });
  it('describes webhook/event triggers and actions', () => {
    expect(describeTrigger({ kind: 'webhook', source: 'sentry', event: 'issue.created' }, options)).toBe('Sentry: Nowy błąd (issue)');
    expect(describeTrigger({ kind: 'webhook', source: 'github', event: 'pull_request.opened' }, options)).toBe('Github: pull_request.opened');
    expect(describeTrigger({ kind: 'event', event: 'task.created' }, options)).toBe('Utworzono zadanie');
    expect(describeAction({ kind: 'post_message', channelId: CHANNEL, body: 'x' }, { channel: () => 'ogolny' })).toBe('Wiadomość na #ogolny');
    expect(describeAction({ kind: 'create_task', projectId: PROJECT, title: 'Fix' }, { project: () => 'Web' })).toBe('Zadanie „Fix” w Web');
    expect(describeAction({ kind: 'run_agent', agentId: '', agentSlug: 'code-reviewer', instruction: 'x' })).toBe('Agent code-reviewer');
  });
  it('formats time', () => {
    const now = Date.parse('2026-11-26T12:00:00Z');
    expect(timeAgo('2026-11-26T11:59:50Z', now)).toBe('przed chwilą');
    expect(timeAgo('2026-11-26T11:00:00Z', now)).toBe('1 godzinę temu');
    expect(timeAgo(null)).toBe('–');
    expect(duration('2026-11-26T12:00:00Z', '2026-11-26T12:00:01.500Z')).toBe('1,5 s');
    expect(duration('2026-11-26T12:00:00Z', null)).toBe('');
  });
});

describe('filters', () => {
  it('round-trips rows and JSON', () => {
    const filter = rowsToFilter([
      { path: 'issue.level', op: 'in', value: 'error, fatal' },
      { path: 'issue.count', op: 'gt', value: '10' },
      { path: 'pr.draft', op: 'ne', value: 'true' },
      { path: 'message.body', op: 'contains', value: 'deploy' },
      { path: '', op: 'eq', value: 'ignored' },
    ]);
    expect(filter).toEqual({ 'issue.level': ['error', 'fatal'], 'issue.count': { $gt: 10 }, 'pr.draft': { $ne: true }, 'message.body': { $contains: 'deploy' } });
    expect(filterToRows(filter)).toEqual([
      { path: 'issue.level', op: 'in', value: 'error, fatal' },
      { path: 'issue.count', op: 'gt', value: '10' },
      { path: 'pr.draft', op: 'ne', value: 'true' },
      { path: 'message.body', op: 'contains', value: 'deploy' },
    ]);
    expect(rowsToFilter([])).toBeUndefined();
    expect(filterToRows({ $or: [] })).toBeNull();
    expect(filterToRows({ a: { $foo: 1 } })).toBeNull();
  });
});

describe('draft', () => {
  it('builds inputs from presets and templates', () => {
    const d = TEMPLATES.sentry.apply({ ...emptyDraft('u1'), projectId: PROJECT });
    const input = draftToInput(d);
    expect(input.trigger).toEqual({ kind: 'webhook', source: 'sentry', event: 'issue.created', filter: { 'issue.level': ['error', 'fatal'] } });
    expect(input.dedupeKey).toBe('{{issue.id}}');
    expect(input.actions[0]).toMatchObject({ kind: 'create_task', priority: 'high', labels: ['bug', 'sentry'] });
    expect(validateDraft(d)).toEqual({ 'action.1': 'Wybierz workflow' });

    const digest = TEMPLATES.digest.apply(emptyDraft('u1'));
    expect(draftToInput(digest).trigger).toEqual({ kind: 'schedule', cron: '', timezone: 'Europe/Warsaw', preset: { type: 'weekdays', time: '09:00' } });
    // empty optional fields are stripped
    expect(draftToInput(digest).actions[0]).not.toHaveProperty('postToChannelId');
  });

  it('validates required fields', () => {
    const d = emptyDraft('u1');
    expect(validateDraft(d)).toMatchObject({ name: expect.any(String), actions: expect.any(String) });
    d.name = 'X';
    d.schedule = { ...d.schedule, preset: 'cron', cron: '0 9' };
    d.actions = [emptyAction('post_message'), { ...emptyAction('create_task'), title: 'T' } as never];
    const e = validateDraft(d);
    expect(e['schedule']).toMatch(/cron/);
    expect(e['action.0']).toBe('Wybierz kanał');
    expect(e['action.1']).toBe('Wybierz projekt zadania');
    d.triggerKind = 'event';
    d.filterJson = '{bad';
    expect(validateDraft(d)['filter']).toBe('Niepoprawny JSON filtra');
    d.filterJson = '["issue.level"]';
    expect(validateDraft(d)['filter']).toBe('Filtr musi być obiektem JSON');
    d.filterJson = '  ';
    expect(validateDraft(d)).not.toHaveProperty('filter');
  });

  it('parses the advanced filter field into a typed result', () => {
    expect(parseFilterJson('')).toEqual({ ok: true, filter: undefined });
    expect(parseFilterJson(' {"issue.level": ["error"], "n": { "$gt": 2 }} ')).toEqual({ ok: true, filter: { 'issue.level': ['error'], n: { $gt: 2 } } });
    expect(parseFilterJson('{bad')).toEqual({ ok: false, error: 'json' });
    for (const text of ['[1]', '"x"', '3', 'null', 'true']) expect(parseFilterJson(text), text).toEqual({ ok: false, error: 'object' });
  });

  it('never builds a trigger without the filter the user typed', () => {
    const d: Draft = { ...emptyDraft('u1'), triggerKind: 'event', event: { event: 'task.created' }, filterJson: '{"task.priority": "high"}' };
    expect(draftTrigger(d)).toEqual({ kind: 'event', event: 'task.created', filter: { 'task.priority': 'high' } });
    expect(() => draftTrigger({ ...d, filterJson: '["high"]' })).toThrow('Filtr musi być obiektem JSON');
  });

  it('loads an existing automation back into the editor', () => {
    const a: AutomationDef = {
      id: 'a1',
      orgId: 'o',
      projectId: PROJECT,
      name: 'PR',
      description: '',
      enabled: true,
      trigger: { kind: 'webhook', source: 'github', event: 'pull_request.opened', filter: { $or: [{ a: 1 }] } },
      actions: [{ kind: 'post_message', channelId: CHANNEL, body: 'Hej' }],
      ownerId: 'u1',
      createdAt: '',
      updatedAt: '',
      lastRunAt: null,
      dedupeKey: '',
      createdBy: 'u1',
      catalogSlug: null,
      lastStatus: null,
    };
    const d = draftFromAutomation(a);
    expect(d.filterJson).toContain('$or');
    expect(draftToInput(d).trigger).toEqual(a.trigger);
    const sched = draftFromAutomation({ ...a, trigger: { kind: 'schedule', cron: '* * * * *', preset: { type: 'interval', minutes: 30 } } });
    expect(sched.schedule).toMatchObject({ preset: 'interval', minutes: 30 });
  });

  it('lists variables for the trigger', () => {
    expect(variablesFor({ triggerKind: 'webhook', webhook: { source: 'sentry', event: 'issue.created' }, event: { event: '' } }, options)).toEqual([
      'issue.id',
      'issue.title',
      'automation.name',
      'date',
    ]);
    expect(variablesFor({ triggerKind: 'event', webhook: { source: '', event: '' }, event: { event: 'task.created' } }, options)).toContain('task.title');
  });
});

describe('integration settings patch', () => {
  const integration = {
    slug: 'github',
    fields: [
      { key: 'token', label: 'Token', type: 'secret', required: true },
      { key: 'webhookSecret', label: 'Sekret', type: 'secret', required: false },
      { key: 'defaultRepo', label: 'Repo', type: 'string', required: false },
    ],
  };
  it('sends typed secrets, clears removed ones and keeps untouched', () => {
    // PLQ-451: GitHub has no project mapping of its own any more (repositories live in the projects)
    const patch = buildSettingsPatch(integration, { token: ' ghp_new ', defaultRepo: 'a/b', webhookSecret: '' }, new Set());
    expect(patch).toEqual({ token: 'ghp_new', defaultRepo: 'a/b' });
    expect(buildSettingsPatch(integration, {}, new Set(['webhookSecret']))).toEqual({ webhookSecret: null });
  });
  it('PLQ-599: never sends a Sentry project mapping (it is set in Projects)', () => {
    const sentry = { slug: 'sentry', fields: [{ key: 'token', label: 'Token', type: 'secret' as const, required: true }] };
    expect(buildSettingsPatch(sentry, {}, new Set())).toEqual({});
  });
  it('lists project repositories with a GitHub name for Integracje → GitHub', () => {
    const repo = (over: Partial<ProjectRepo>): ProjectRepo => ({
      id: 'r',
      orgId: 'o',
      projectId: PROJECT,
      slug: 's',
      name: 'n',
      role: 'other',
      description: '',
      sourceKind: 'github',
      source: 'acme/a',
      githubRepo: 'acme/a',
      defaultBranch: null,
      primary: false,
      position: 0,
      createdAt: '',
      updatedAt: '',
      ...over,
    });
    const rows = githubRepoRows(
      [repo({ id: '1', githubRepo: 'acme/z' }), repo({ id: '2', githubRepo: 'acme/b', primary: true }), repo({ id: '3', sourceKind: 'path', githubRepo: null }), repo({ id: '4', projectId: 'gone' })],
      [{ id: PROJECT, name: 'Sklep' }],
    );
    expect(rows.map((r) => [r.repo, r.projectName, r.primary])).toEqual([
      ['acme/b', 'Sklep', true],
      ['acme/z', 'Sklep', false],
    ]);
  });
  it('reads older Sentry rows from settings', () => {
    expect(legacySentryRows({ projects: [{ projectId: PROJECT, sentryProject: ' backend ' }, { bad: true }, { projectId: PROJECT, sentryProject: '' }] })).toEqual([
      { projectId: PROJECT, sentryProject: 'backend' },
    ]);
    expect(legacySentryRows({})).toEqual([]);
  });
  it('PLQ-599: lists the Sentry mapping in the server order (older row, repository, project)', () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    const projects = [
      { id: OTHER, name: 'Admin', createdAt: '2026-02-01T00:00:00.000Z', settings: { sentryProject: 'admin' } },
      { id: PROJECT, name: 'Sklep', createdAt: '2026-01-01T00:00:00.000Z', settings: { sentryProject: 'web' } },
    ];
    const repos = [
      { projectId: OTHER, name: 'panel', primary: false, sentryProject: 'web' },
      { projectId: PROJECT, name: 'api', primary: true, sentryProject: 'shop-api' },
      { projectId: PROJECT, name: 'docs', primary: false, sentryProject: null },
      { projectId: 'gone', name: 'x', primary: true, sentryProject: 'x' },
    ];
    const rows = sentryMappingRows([{ projectId: OTHER, sentryProject: 'Shop-API' }], repos, projects);
    expect(rows.map((r) => [r.sentryProject, r.projectName, r.repoName, r.source, r.used])).toEqual([
      ['Shop-API', 'Admin', null, 'older', true],
      ['shop-api', 'Sklep', 'api', 'repository', false],
      ['web', 'Admin', 'panel', 'repository', true],
      ['web', 'Sklep', null, 'project', false],
      ['admin', 'Admin', null, 'project', true],
    ]);
  });
});
