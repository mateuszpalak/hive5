import { describe, expect, it } from 'vitest';
import type { Task } from '@hive/contracts';
import { activityText, dateFromInput, dateInputValue, isOverdue, linkView, relativeTime } from './format';
import {
  boardSwitcherKind,
  collectLinearProjects,
  collectLabels,
  EMPTY_FILTERS,
  groupByColumn,
  hasActiveFilters,
  inView,
  matchesFilters,
  moveTaskLocally,
  pickView,
  positionAt,
  serverIndex,
  statusFor,
  taskKeyPrefix,
} from './logic';
import type { TaskActivity, TaskBoard, TaskColumn } from './types';

const ME = 'u-me';
const col = (key: string, i: number): TaskColumn => ({ id: key, projectId: 'p', boardId: 'b', key, name: key, color: null, position: i, isDone: key === 'done' });
const COLUMNS = ['backlog', 'todo', 'done'].map(col);

let n = 0;
function task(over: Partial<Task> = {}): Task {
  n++;
  return {
    id: `t${n}`,
    orgId: 'o',
    repoId: null,
    boardId: 'b',
    projectId: 'p',
    number: n,
    title: `Zadanie ${n}`,
    description: '',
    status: 'backlog',
    priority: 'none',
    assignee: null,
    labels: [],
    source: { kind: 'hive' },
    context: {},
    links: [],
    position: n * 1024,
    createdBy: { kind: 'system' },
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    dueAt: null,
    ...over,
  };
}

describe('filters', () => {
  const mine = task({ assignee: { kind: 'user', id: ME }, labels: ['Bug'], title: 'Napraw łącze' });
  const agent = task({ assignee: { kind: 'agent', id: 'a1' }, source: { kind: 'linear', externalId: 'x' } });
  const free = task({ description: 'Szczegóły wdrożenia' });

  it('matches assignee, label, source and text (accent-insensitive)', () => {
    const f = (p: Partial<typeof EMPTY_FILTERS>) => [mine, agent, free].filter((t) => matchesFilters(t, { ...EMPTY_FILTERS, ...p }, ME, 'WEB')).map((t) => t.id);
    expect(f({})).toEqual([mine.id, agent.id, free.id]);
    expect(f({ assignee: 'me' })).toEqual([mine.id]);
    expect(f({ assignee: 'agent:a1' })).toEqual([agent.id]);
    expect(f({ assignee: 'none' })).toEqual([free.id]);
    expect(f({ label: 'bug' })).toEqual([mine.id]);
    expect(f({ source: 'linear' })).toEqual([agent.id]);
    expect(f({ q: 'lacze' })).toEqual([mine.id]);
    expect(f({ q: 'wdrozenia' })).toEqual([free.id]);
    expect(f({ q: `#${agent.number}` })).toEqual([agent.id]);
    expect(f({ q: `web-${free.number}` })).toEqual([free.id]);
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...EMPTY_FILTERS, q: ' x ' })).toBe(true);
  });

  it('collects labels by frequency', () => {
    expect(collectLabels([task({ labels: ['ui', 'bug'] }), task({ labels: ['Bug'] }), task({ labels: ['api'] })])).toEqual(['bug', 'api', 'ui']);
  });
});

describe('board ordering', () => {
  it('groups by column and sorts by position; unknown statuses go to the first column', () => {
    const a = task({ status: 'todo', position: 2000 });
    const b = task({ status: 'todo', position: 1000 });
    const c = task({ status: 'ghost' });
    const g = groupByColumn([a, b, c], COLUMNS);
    expect(g['todo']!.map((t) => t.id)).toEqual([b.id, a.id]);
    expect(g['backlog']!.map((t) => t.id)).toEqual([c.id]);
    expect(g['done']).toEqual([]);
  });

  it('translates filtered neighbours to a server index', () => {
    const full = ['a', 'b', 'c', 'd'];
    expect(serverIndex(full, 'x', 'b', 'c')).toBe(2);
    expect(serverIndex(full, 'x', null, 'a')).toBe(0);
    expect(serverIndex(full, 'x', 'd', null)).toBe(4);
    expect(serverIndex(full, 'b', 'c', 'd')).toBe(2);
    expect(serverIndex(full, 'x', null, null)).toBe(4);
  });

  it('moves a task optimistically between neighbours', () => {
    const a = task({ status: 'done', position: 1024 });
    const b = task({ status: 'done', position: 2048 });
    const m = task({ status: 'todo' });
    const moved = moveTaskLocally([a, b, m], m.id, 'done', 1).find((t) => t.id === m.id)!;
    expect(moved).toMatchObject({ status: 'done', position: 1536 });
    expect(positionAt([], 0)).toBe(1024);
    expect(positionAt([1024], 0)).toBe(0);
  });

  it('builds key prefixes like the server', () => {
    expect(taskKeyPrefix('web-app')).toBe('WEBA');
    expect(taskKeyPrefix('')).toBe('TASK');
  });
});

describe('format', () => {
  it('formats dates and relative times', () => {
    const now = Date.parse('2026-11-26T12:00:00.000Z');
    expect(relativeTime('2026-11-26T11:59:50.000Z', now)).toBe('przed chwilą');
    expect(relativeTime('2026-11-26T11:00:00.000Z', now)).toMatch(/godzin/);
    expect(dateInputValue('2026-12-24T00:00:00.000Z')).toBe('2026-12-24');
    expect(dateFromInput('2026-12-24')).toBe('2026-12-24T00:00:00.000Z');
    expect(dateFromInput('')).toBeNull();
    expect(isOverdue('2026-11-20T00:00:00.000Z', now)).toBe(true);
    expect(isOverdue('2026-11-26T00:00:00.000Z', now)).toBe(false);
  });

  it('maps links to in-app routes or external urls', () => {
    expect(linkView({ kind: 'message', channelId: 'c', messageId: 'm' })).toEqual({ label: 'Wiadomość w czacie', to: '/chat/c?message=m' });
    expect(linkView({ kind: 'url', url: 'https://linear.app/x', title: 'Linear ENG-1' })).toEqual({ label: 'Linear ENG-1', href: 'https://linear.app/x' });
    const run = { kind: 'workflow_run', runId: 'r' } as const;
    expect(linkView(run)).toEqual({ label: 'Przebieg workflow', to: '/workflows/runs/r' });
    expect(linkView(run, { r: { title: 'Delivery', runStatus: 'blocked' } })).toMatchObject({ label: 'Delivery', state: { label: 'Czeka na człowieka', tone: 'waiting' } });
    expect(linkView(run, { r: { title: 'Delivery', runStatus: 'blocked', onHold: true } }).state).toEqual({ label: 'Wstrzymano', tone: 'warning' });
    expect(linkView({ kind: 'message', channelId: 'c', messageId: 'm' }, { m: { title: 'Please **fix** it', author: 'Ala' } }).label).toBe('Ala: Please fix it');
  });

  it('describes activity in Polish', () => {
    const a = (kind: TaskActivity['kind'], data: TaskActivity['data']): TaskActivity => ({ id: 'x', taskId: 't', actor: { kind: 'system' }, kind, data, createdAt: '' });
    const name = (_k: 'user' | 'agent', id: string) => (id === 'u1' ? 'Ala' : '?');
    expect(activityText(a('status_changed', { from: 'todo', to: 'done', fromName: 'Do zrobienia', toName: 'Gotowe' }), name)).toBe('przeniósł(a) z „Do zrobienia” do „Gotowe”');
    expect(activityText(a('assigned', { to: { kind: 'user', id: 'u1' } }), name)).toBe('przypisał(a) do: Ala');
    expect(activityText(a('assigned', { to: null }), name)).toBe('usunął(-ęła) przypisanie');
    expect(activityText(a('labels_changed', { added: ['bug'], removed: [], origin: 'linear' }), name)).toBe('dodał(a) etykiety: bug (z Linear)');
    expect(activityText(a('updated', { fields: ['title', 'description'] }), name)).toBe('zmienił(a) tytuł, opis');
    expect(activityText(a('linear_pushed', { stateName: 'Done' }), name)).toBe('zaktualizowano status w Linear: Done');
  });
});

describe('boards (D36)', () => {
  const b = (id: string, isDefault = false): TaskBoard => ({
    id,
    orgId: 'o',
    projectId: 'p',
    name: id,
    slug: id,
    description: '',
    team: null,
    position: 0,
    isDefault,
    defaultRepoIds: [],
    createdAt: '',
    updatedAt: '',
  });

  it('keeps a task in the views of its own board only', () => {
    expect(inView({ board: b('a') }, { boardId: 'a' })).toBe(true);
    expect(inView({ board: b('a') }, { boardId: 'c' })).toBe(false);
    expect(inView({ board: null }, { boardId: 'c' })).toBe(true);
    expect(inView({}, { boardId: 'c' })).toBe(true);
    expect(inView({ board: null }, { boardId: 'c', hidden: true })).toBe(false);
  });

  it('opens the remembered board while it exists, else the default one', () => {
    const boards = [b('a', true), b('c')];
    expect(pickView(boards, 'c')).toBe('c');
    expect(pickView(boards, 'gone')).toBeNull();
    expect(pickView(boards, 'all')).toBe('all');
    expect(pickView([b('a', true)], 'all')).toBeNull();
    expect(pickView(undefined, 'c')).toBe('c');
    expect(pickView(boards, undefined)).toBeNull();
  });

  it('shows tabs while they fit and a select beyond four boards', () => {
    expect([1, 2, 4, 5].map(boardSwitcherKind)).toEqual(['none', 'tabs', 'tabs', 'select']);
  });

  it('describes a move to another board', () => {
    const a = { id: 'x', taskId: 't', actor: { kind: 'system' }, kind: 'board_changed', data: { from: 'a', to: 'c', fromName: 'Główna', toName: 'Bugi' }, createdAt: '' } as TaskActivity;
    expect(activityText(a, () => '')).toBe('przeniósł(a) z tablicy „Główna” na „Bugi”');
  });

  it('keeps the column when the board has it, else the first one', () => {
    expect(statusFor(COLUMNS, 'todo')).toBe('todo');
    expect(statusFor(COLUMNS, 'qa')).toBe('backlog');
    expect(statusFor(COLUMNS, undefined)).toBe('backlog');
  });
});

describe('Linear projects on the board (PLQ-989, D234)', () => {
  const linear = (projectId: string | null | undefined, projectName: string | null = null) =>
    task({ source: { kind: 'linear' }, context: { linear: { ...(projectId === undefined ? {} : { projectId }), projectName } } });

  it('lists each Linear project once, the issues without one last', () => {
    const tasks = [linear(null), linear('w', 'Website'), linear('a', 'App'), linear('w', 'Website'), linear(undefined), task()];
    expect(collectLinearProjects(tasks)).toEqual([
      { id: 'a', name: 'App' },
      { id: 'w', name: 'Website' },
      { id: 'none', name: null },
    ]);
  });

  it('filters by one of them', () => {
    const only = (linearProject: string) => (t: Task) => matchesFilters(t, { ...EMPTY_FILTERS, linearProject }, ME);
    expect([linear('w'), linear('a'), linear(null), task()].map(only('w'))).toEqual([true, false, false, false]);
    expect([linear('w'), linear(null), task()].map(only('none'))).toEqual([false, true, false]);
  });
});
