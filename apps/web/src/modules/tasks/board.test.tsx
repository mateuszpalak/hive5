import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Task } from '@hive/contracts';
import { Board } from './Board';
import type { TaskColumn } from './types';
import { registerModuleSlots } from '@/lib/slots';

vi.mock('./api', () => ({
  useAssignees: () => ({ data: { users: [{ kind: 'user', id: 'u1', name: 'Ala Nowak', avatar: null }], agents: [], agentsAvailable: true } }),
}));

afterEach(() => {
  cleanup();
  registerModuleSlots([]);
});

const columns: TaskColumn[] = [
  { id: '1', projectId: 'p', boardId: 'b', key: 'todo', name: 'Do zrobienia', color: '#2563eb', position: 0, isDone: false },
  { id: '2', projectId: 'p', boardId: 'b', key: 'done', name: 'Gotowe', color: '#16a34a', position: 1, isDone: true },
];

const mk = (n: number, over: Partial<Task> = {}): Task => ({
  id: `t${n}`,
  orgId: 'o',
  boardId: 'b',
  repoId: null,
  projectId: 'p',
  number: n,
  title: `Zadanie ${n}`,
  description: '',
  status: 'todo',
  priority: 'high',
  assignee: null,
  labels: [],
  source: { kind: 'hive' },
  context: {},
  links: [],
  position: n * 1024,
  createdBy: { kind: 'system' },
  createdAt: '',
  updatedAt: '',
  dueAt: null,
  ...over,
});

describe('Board', () => {
  it('renders columns with counts and cards; opens, adds and moves via the menu', () => {
    const tasks = [mk(1, { labels: ['bug'], assignee: { kind: 'user', id: 'u1' } }), mk(2), mk(3, { status: 'done', source: { kind: 'linear', externalId: 'x' } })];
    const onOpen = vi.fn();
    const onMove = vi.fn();
    const onAdd = vi.fn();
    render(<Board columns={columns} tasks={tasks.slice(0, 1).concat(tasks[2]!)} allTasks={tasks} keyPrefix="WEB" onOpen={onOpen} onMove={onMove} onAdd={onAdd} />);

    const todo = screen.getByRole('region', { name: 'Do zrobienia' });
    expect(within(todo).getByText('1/2')).toBeTruthy();
    expect(within(todo).getByText('bug')).toBeTruthy();
    expect(within(todo).getByText('WEB-1')).toBeTruthy();
    const done = screen.getByRole('region', { name: 'Gotowe' });
    expect(within(done).getByText('Linear')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'WEB-1: Zadanie 1' }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }));

    fireEvent.click(within(done).getByRole('button', { name: 'Dodaj zadanie do „Gotowe”' }));
    expect(onAdd).toHaveBeenCalledWith('done');

    fireEvent.click(within(todo).getByRole('button', { name: 'Akcje zadania' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Gotowe' }));
    expect(onMove).toHaveBeenCalledWith({ taskId: 't1', status: 'done', index: 1 });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('keeps empty lanes passive on an empty board, actionable once the board has tasks', () => {
    const onAdd = vi.fn();
    render(<Board columns={columns} tasks={[]} allTasks={[]} keyPrefix="WEB" onOpen={vi.fn()} onMove={vi.fn()} onAdd={onAdd} />);
    expect(screen.queryByRole('button', { name: /^(Dodaj zadanie|Pusto, dodaj zadanie)$/ })).toBeNull();
    expect(screen.getByText('Tu wylądują skończone zadania')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj zadanie do „Do zrobienia”' }));
    expect(onAdd).toHaveBeenCalledWith('todo');
    cleanup();

    const done = mk(1, { status: 'done' });
    render(<Board columns={columns} tasks={[done]} allTasks={[done]} keyPrefix="WEB" onOpen={vi.fn()} onMove={vi.fn()} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pusto, dodaj zadanie' }));
    expect(onAdd).toHaveBeenLastCalledWith('todo');
  });

  it('collapses empty lanes beside an open task and draws done cards like the others', () => {
    const done = mk(1, { status: 'done' });
    render(<Board columns={columns} tasks={[done]} allTasks={[done]} keyPrefix="WEB" onOpen={vi.fn()} onMove={vi.fn()} onAdd={vi.fn()} selectedId="t1" />);
    const todo = screen.getByRole('region', { name: 'Do zrobienia' });
    expect(within(todo).queryByRole('button', { name: 'Pusto, dodaj zadanie' })).toBeNull();
    expect(within(todo).getByRole('button', { name: 'Dodaj zadanie do „Do zrobienia”' })).toBeTruthy();
    const card = screen.getByRole('button', { name: 'WEB-1: Zadanie 1' });
    expect(card.className).not.toMatch(/opacity-80/);
    expect(within(card).getByText('Zadanie 1').className).not.toMatch(/line-through/);
  });

  it('shows only a high or urgent priority, icons for the origin and words for a live agent', () => {
    const run = { runId: 'r', agentId: 'a', agentName: 'Bug Triager', status: 'running', startedAt: '', startedBy: { kind: 'system' } };
    const tasks = [
      mk(1, { priority: 'urgent' }),
      mk(2, { priority: 'medium' }),
      mk(3, {
        priority: 'none',
        links: [{ kind: 'workflow_run', runId: 'w' }],
        context: { conversation: { channelId: 'c', messageId: 'm', threadId: null }, agentRuns: [run] },
      }),
    ];
    render(<Board columns={columns} tasks={tasks} allTasks={tasks} keyPrefix="WEB" onOpen={vi.fn()} onMove={vi.fn()} onAdd={vi.fn()} />);
    expect(screen.getByText('Pilny')).toBeTruthy();
    expect(screen.queryByText('Średni')).toBeNull();
    expect(screen.queryByText('Brak')).toBeNull();
    const third = screen.getByText('WEB-3').parentElement!.parentElement!;
    expect(third.querySelector('[role="img"][aria-label="Z rozmowy"]')).not.toBeNull();
    expect(third.querySelector('[role="img"][aria-label="Ma przebieg workflow"]')).not.toBeNull();
    expect(within(third).getByText('Bug Triager pracuje')).toBeTruthy();
  });

  it('gives other modules the bottom edge of a card, except in a done column', () => {
    registerModuleSlots([{ id: 'x', slots: { 'task.card.edge': [{ id: 'e', order: 1, component: ({ taskId }) => <span role="img" aria-label={`Progress of ${taskId}`} /> }] } }]);
    const tasks = [mk(1), mk(2, { status: 'done' })];
    render(<Board columns={columns} tasks={tasks} allTasks={tasks} keyPrefix="WEB" onOpen={vi.fn()} onMove={vi.fn()} onAdd={vi.fn()} />);
    const describing = (name: string) =>
      screen
        .getByRole('button', { name })
        .getAttribute('aria-describedby')!
        .split(' ')
        .map((id) => document.getElementById(id));
    const [edge, dragHelp] = describing('WEB-1: Zadanie 1');
    expect(edge!.firstElementChild!.getAttribute('aria-label')).toBe('Progress of t1');
    expect(dragHelp!.textContent).not.toBe('');
    expect(describing('WEB-2: Zadanie 2')).toEqual([dragHelp]);
    expect(document.querySelectorAll('[aria-label^="Progress of"]')).toHaveLength(1);
  });
});
