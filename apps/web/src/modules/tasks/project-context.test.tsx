import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const BOARDS = [
  { id: 'main', projectId: 'p1', name: 'Główna', isDefault: true },
  { id: 'pay', projectId: 'p1', name: 'Płatności', isDefault: false },
];
let project: { id: string; name: string } | null = null;
const PROJECTS = [
  { id: 'p1', name: 'Platforma', slug: 'plat' },
  { id: 'p2', name: 'Sklep', slug: 'shop' },
];
let projects = PROJECTS;
let settings: Record<string, unknown> = {};
let pathname = '/tasks';
const setProject = vi.fn();
const updateSettings = vi.fn(async (patch: Record<string, unknown>) => {
  settings = { ...settings, ...patch };
  return settings;
});
const navigate = vi.fn();
const useBoard = vi.fn((projectId: string | null, view: string | null) => ({
  isLoading: false,
  error: null,
  refetch: vi.fn(),
  data: projectId
    ? {
        project: { id: projectId, name: 'Platforma', slug: 'plat' },
        board: view === 'all' ? null : (BOARDS.find((b) => b.id === view) ?? BOARDS[0]),
        boards: BOARDS,
        columns: [],
        tasks: [],
        boardCounts: {},
      }
    : undefined,
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useParams: () => ({}),
  useSearch: () => ({}),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname } }),
}));
vi.mock('@/shell', async () => {
  class ApiError extends Error {
    status = 500;
  }
  return {
    ...(await vi.importActual<object>('@/lib/i18n')),
    ApiError,
    useBreadcrumbTail: () => undefined,
    TopBarActions: () => null,
    useMediaQuery: () => false,
    usePanelCollapsed: () => [false, () => undefined],
    PickProjectState: ({ title }: { title: string }) => (
      <div>
        <p>{title}</p>
        <button type="button" onClick={() => setProject('p1')}>
          Platforma
        </button>
      </div>
    ),
    SidebarItem: ({ label, active, onClick }: { label: string; active?: boolean; onClick?: () => void }) => (
      <button type="button" aria-current={active ? 'page' : undefined} onClick={onClick}>
        {label}
      </button>
    ),
    SidebarNavGroup: ({ label, children }: { label?: string; children: ReactNode }) => (
      <div>
        <p>{label}</p>
        {children}
      </div>
    ),
    useSession: () => ({
      project,
      projects,
      setProject,
      user: { id: 'u1' },
      settings,
      updateSettings,
      hasRole: () => true,
    }),
  };
});
vi.mock('./api', () => ({
  useBoard: (projectId: string | null, view: string | null) => useBoard(projectId, view),
  useTaskDetail: () => ({ data: undefined, isLoading: false }),
  useMoveTask: () => ({ mutate: vi.fn() }),
  useTasksRealtime: () => {},
  useLinearStatus: () => ({ data: undefined }),
  useLinearSync: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('./Board', () => ({ Board: () => <div data-testid="board" /> }));
vi.mock('./boards', () => ({ BoardsDialog: () => null, BoardSwitcher: () => null }));
vi.mock('./dialogs', () => ({ ColumnsDialog: () => null, CreateTaskDialog: () => null }));
vi.mock('./TaskDrawer', () => ({ TaskDrawer: () => null }));
vi.mock('./parts', () => ({ LinearGlyph: () => null, useActorLookup: () => ({ options: undefined }) }));

import { BoardsSection } from './Sidebar';
import { TasksPage } from './TasksPage';

beforeEach(() => {
  project = null;
  projects = PROJECTS;
  settings = {};
  pathname = '/tasks';
  setProject.mockClear();
  updateSettings.mockClear();
  navigate.mockClear();
  useBoard.mockClear();
});
afterEach(cleanup);

describe('TasksPage project context (PLQ-460)', () => {
  it('shows the top bar project without a project select of its own', () => {
    project = { id: 'p1', name: 'Platforma' };
    render(<TasksPage />);
    expect(screen.getByRole('heading', { name: 'Główna' })).toBeTruthy();
    expect(screen.getByText('Platforma')).toBeTruthy();
    expect(screen.queryByLabelText('Projekt')).toBeNull();
    expect(screen.getByTestId('board')).toBeTruthy();
    expect(useBoard).toHaveBeenCalledWith('p1', null);
  });

  it('asks to pick a project in the top bar instead of showing the first project', () => {
    render(<TasksPage />);
    expect(screen.getByText('Wybierz projekt')).toBeTruthy();
    expect(screen.queryByTestId('board')).toBeNull();
    expect(useBoard).not.toHaveBeenCalledWith('p1', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Platforma' }));
    expect(setProject).toHaveBeenCalledWith('p1');
  });
});

describe('Zadania section sidebar (PLQ-460)', () => {
  it('lists the boards of the top bar project, not the projects', () => {
    project = { id: 'p1', name: 'Platforma' };
    settings = { tasks: { lastBoard: { p1: 'pay' } } };
    render(<BoardsSection />);
    expect(screen.queryByRole('button', { name: 'Sklep' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Płatności' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Główna' }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Wszystkie tablice' }));
    expect(updateSettings).toHaveBeenCalledWith({ tasks: { lastBoard: { p1: 'all' } } });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('opens the board screen from another page and remembers the board', () => {
    project = { id: 'p1', name: 'Platforma' };
    pathname = '/dashboard';
    render(<BoardsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Płatności' }));
    expect(updateSettings).toHaveBeenCalledWith({ tasks: { lastBoard: { p1: 'pay' } } });
    expect(navigate).toHaveBeenCalledWith({ to: '/tasks' });
  });

  it('points to the top bar while it says „Wszystkie projekty”', () => {
    render(<BoardsSection />);
    expect(screen.getByText(/Wybierz projekt w górnym pasku/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says there are no projects when the org has none', () => {
    projects = [];
    render(<BoardsSection />);
    expect(screen.getByText('Brak projektów')).toBeTruthy();
  });
});
