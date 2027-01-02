import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Task } from '@hive/contracts';
import { clearNewTaskRequest, openNewTask } from './new-task';

const PROJECTS = [
  { id: 'p1', name: 'Aplikacja', slug: 'app' },
  { id: 'p2', name: 'Płatności', slug: 'pay' },
  { id: 'p3', name: 'Archiwum', slug: 'arch' },
];
const COLUMNS = [
  { id: 'c1', key: 'todo', name: 'Do zrobienia', color: null, isDone: false, position: 0 },
  { id: 'c2', key: 'done', name: 'Gotowe', color: null, isDone: true, position: 1 },
];
const task = (projectId: string, number: number, over: Partial<Task> = {}): Task =>
  ({
    id: `${projectId}-${number}`,
    projectId,
    boardId: 'b',
    number,
    title: `Zadanie ${projectId} ${number}`,
    description: '',
    status: 'todo',
    priority: 'none',
    assignee: null,
    labels: [],
    source: { kind: 'hive' },
    context: {},
    links: [],
    position: number,
    dueAt: null,
    ...over,
  }) as Task;

let tasks: Record<string, Task[]> = {};
let failing: string | null = null;
let search: Record<string, string> = {};
const refetch = vi.fn();
const setProject = vi.fn();
const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate, useParams: () => ({}), useSearch: () => search }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useAgentList: () => ({ data: [], isLoading: false }),
  ModuleSlot: () => null,
  useBreadcrumbTail: () => undefined,
  useMediaQuery: () => false,
  useSession: () => ({ projects: PROJECTS, setProject, user: { id: 'me' }, hasRole: () => true }),
}));
vi.mock('./api', () => ({
  useAllBoards: (projects: typeof PROJECTS) =>
    projects.map((project) => ({
      project,
      query:
        failing === project.id
          ? { error: new Error('offline'), isLoading: false, refetch }
          : { isLoading: false, error: null, data: { project, board: null, boards: [{ id: 'b', name: 'Główna', isDefault: true }], columns: COLUMNS, tasks: tasks[project.id] ?? [] } },
    })),
  useTasksRealtime: () => {},
  useAssignees: () => ({ data: undefined }),
}));
vi.mock('./dialogs', () => ({ CreateTaskDialog: ({ projectId, projects }: { projectId: string; projects: unknown[] }) => <p>{`nowe w ${projectId} z ${projects.length}`}</p> }));
vi.mock('./TaskViewTabs', () => ({ TaskViewTabs: () => null }));
vi.mock('./TaskDrawer', () => ({ TaskDrawer: () => null }));

import { AllTasks } from './AllTasks';

afterEach(() => {
  cleanup();
  act(() => clearNewTaskRequest());
  tasks = {};
  failing = null;
  search = {};
  vi.clearAllMocks();
});

describe('All tasks without a project (PLQ-974)', () => {
  it('groups the tasks by project and column, and names the projects without tasks once', () => {
    tasks = { p1: [task('p1', 1), task('p1', 2, { status: 'done' })], p2: [task('p2', 1)] };
    render(<AllTasks />);
    const app = within(screen.getByRole('region', { name: 'Aplikacja' }));
    expect(app.getByRole('heading', { name: /Gotowe/ })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Płatności' })).queryByRole('heading', { name: /Gotowe/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Archiwum' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Archiwum' }));
    expect(setProject).toHaveBeenCalledWith('p3');
  });

  it('opens a task without leaving all projects', () => {
    tasks = { p2: [task('p2', 1)] };
    render(<AllTasks />);
    fireEvent.click(screen.getByRole('button', { name: 'PAY-1: Zadanie p2 1' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/tasks/$taskId', params: { taskId: 'p2-1' }, search: {} });
    expect(setProject).not.toHaveBeenCalled();
  });

  it('shows a few cards of a long column and leads to the board for the rest', () => {
    tasks = { p1: Array.from({ length: 7 }, (_, i) => task('p1', i + 1)) };
    render(<AllTasks />);
    expect(screen.getAllByRole('button', { name: /^APP-/ })).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Jeszcze 3 na tablicy' }));
    expect(setProject).toHaveBeenCalledWith('p1');
  });

  it('keeps the chosen view', () => {
    search = { view: 'mine' };
    tasks = { p1: [task('p1', 1), task('p1', 2, { assignee: { kind: 'user', id: 'me' } })] };
    render(<AllTasks />);
    expect(screen.getAllByRole('button', { name: /^APP-/ })).toHaveLength(1);
  });

  it('says which project did not load and shows the others', () => {
    failing = 'p1';
    tasks = { p2: [task('p2', 1)] };
    render(<AllTasks />);
    expect(screen.getByText('Nie udało się wczytać zadań projektu Aplikacja')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Płatności' })).toBeTruthy();
  });

  it('opens the new task dialog with a choice of project, also from the menu', () => {
    render(<AllTasks />);
    act(() => openNewTask());
    expect(screen.getByText('nowe w p1 z 3')).toBeTruthy();
  });
});
