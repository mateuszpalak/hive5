import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const get = vi.fn();
const PROJECT = { id: 'p1', name: 'Płatności' };
// the app's project context (top bar); null = all projects
let currentProject: typeof PROJECT | null = null;
// an older UserSettings.dashboard may still carry its own project (pre-PLQ-441)
const settings = { dashboard: { projectId: 'p-old', widgets: [] } };
vi.mock('@/shell', () => ({
  api: { get: (...a: unknown[]) => get(...a) },
  useSectionSidebarOpen: () => false,
  useRightSidebarOpen: () => false,
  useRightPanel: () => ({ open: false, desktop: true, setOpen: () => {}, toggle: () => {} }),
  useSession: () => ({
    user: { name: 'Ala Smoke', email: 'ala@smoke.test' },
    org: { id: 'org-1' },
    settings,
    updateSettings: vi.fn(),
    projects: [PROJECT, { id: 'p-old', name: 'Stary' }],
    project: currentProject,
  }),
  useFeature: () => false,
  ws: { on: () => () => {} },
  detectMac: () => true,
  isEditableTarget: () => false,
  isModalOpen: () => false,
  matchesShortcut: () => false,
}));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: vi.fn() } }) }));
// the widgets have their own tests; here only the page's project scope matters
vi.mock('./OnboardingBar', () => ({ OnboardingBar: () => null }));
vi.mock('./DashboardGrid', () => ({ DashboardGrid: () => <div data-testid="grid" /> }));

import { DashboardPage } from './DashboardPage';

const data = { decisions: [], activity: [], counters: {}, agents: [], limits: [], teamLimits: [], unavailable: [] };

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DashboardPage />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  get.mockReset();
  currentProject = null;
});

describe('DashboardPage project scope (PLQ-441)', () => {
  it('has no project select of its own; „Dostosuj” stays', async () => {
    get.mockResolvedValue(data);
    renderPage();
    await screen.findByTestId('grid');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByLabelText('Projekt')).toBeNull();
    expect(screen.getByRole('button', { name: 'Dostosuj' })).toBeTruthy();
  });

  it('shows the org-wide view when the top bar says all projects, ignoring an old saved dashboard project', async () => {
    get.mockResolvedValue(data);
    renderPage();
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/dashboard', { query: {} }));
    expect(get).not.toHaveBeenCalledWith('/api/dashboard', { query: { projectId: 'p-old' } });
  });

  it('follows the project chosen in the top bar', async () => {
    currentProject = PROJECT;
    get.mockResolvedValue(data);
    renderPage();
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/dashboard', { query: { projectId: 'p1' } }));
  });
});
