import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const get = vi.fn();
const PROJECT = { id: 'p1', name: 'Płatności' };
// the app's project context (top bar); null = all projects
let currentProject: typeof PROJECT | null = null;
// an older UserSettings.dashboard may still carry its own project (pre-PLQ-441)
let settings: Record<string, unknown> = { dashboard: { projectId: 'p-old', widgets: [] } };
// the Inbox preview feature (tabs Overview / Inbox)
let inboxOn = false;
const wsHandlers = new Map<string, () => void>();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a) },
  ModuleSlot: () => null,
  AddDeviceCard: () => null,
  useSession: () => ({
    user: { name: 'Ala Smoke', email: 'ala@smoke.test' },
    org: { id: 'org-1' },
    settings,
    updateSettings: vi.fn(),
    projects: [PROJECT, { id: 'p-old', name: 'Stary' }],
    project: currentProject,
  }),
  useFeature: () => inboxOn,
  useWsEvent: (type: string, handler: () => void, enabled = true) => {
    if (enabled) wsHandlers.set(type, handler);
  },
  ws: { on: () => () => {} },
}));
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ history: { push: vi.fn() } }),
  useRouterState: () => undefined,
  useNavigate: () => vi.fn(),
  Link: ({ children, to, search: _s, ...rest }: { children: ReactNode; to: string; search?: unknown }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));
// the widgets have their own tests; here only the page's project scope matters
vi.mock('./OnboardingBar', () => ({ OnboardingBar: () => null }));
vi.mock('./DashboardGrid', () => ({ DashboardGrid: ({ after }: { after?: ReactNode }) => <div data-testid="grid">{after}</div> }));

import { DashboardPage } from './DashboardPage';
import { WIDGETS } from './logic';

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
  inboxOn = false;
  wsHandlers.clear();
  settings = { dashboard: { projectId: 'p-old', widgets: [] } };
});

describe('DashboardPage project scope (PLQ-441)', () => {
  it('has no project select of its own', async () => {
    get.mockResolvedValue(data);
    renderPage();
    await screen.findByTestId('grid');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByLabelText('Projekt')).toBeNull();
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

describe('DashboardPage customisation entry points (PLQ-461, D61)', () => {
  it("the header's „…” menu opens „Dostosuj pulpit” as a dialog", async () => {
    get.mockResolvedValue(data);
    renderPage();
    await screen.findByTestId('grid');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Więcej' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Dostosuj pulpit' }));
    expect(screen.getByRole('dialog', { name: 'Dostosuj pulpit' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Domyślny układ' })).toBeTruthy();
  });

  it('the all-hidden empty state opens the same dialog', async () => {
    settings = { dashboard: { widgets: WIDGETS.map((w) => ({ id: w.id, visible: false })) } };
    get.mockResolvedValue(data);
    renderPage();
    await screen.findByText(/Wszystkie widżety są ukryte/);
    fireEvent.click(screen.getByRole('button', { name: 'Dostosuj pulpit' }));
    expect(screen.getByRole('dialog', { name: 'Dostosuj pulpit' })).toBeTruthy();
  });
});

describe('DashboardPage Inbox tab counter', () => {
  const route = (count: number) => (url: string) => Promise.resolve(url === '/api/dashboard/inbox/count' ? { count, unread: count, needsAction: 0 } : data);
  const inboxTab = () => screen.getByRole('tab', { name: /Skrzynka/ });

  it('shows the server count of unread / waiting items, live on inbox.changed', async () => {
    inboxOn = true;
    currentProject = PROJECT;
    get.mockImplementation(route(3));
    renderPage();
    await waitFor(() => expect(inboxTab().textContent).toContain('3'));
    expect(get).toHaveBeenCalledWith('/api/dashboard/inbox/count', { query: { projectId: 'p1' } });
    get.mockImplementation(route(0));
    wsHandlers.get('inbox.changed')!();
    // 0: no badge
    await waitFor(() => expect(inboxTab().textContent).not.toMatch(/\d/));
  });

  it('caps the badge at 99+', async () => {
    inboxOn = true;
    get.mockImplementation(route(250));
    renderPage();
    await waitFor(() => expect(inboxTab().textContent).toContain('99+'));
  });

  it('without the Inbox preview: no tabs and no count request', async () => {
    get.mockResolvedValue(data);
    renderPage();
    await screen.findByTestId('grid');
    expect(screen.queryByRole('tab')).toBeNull();
    expect(get).not.toHaveBeenCalledWith('/api/dashboard/inbox/count', expect.anything());
  });
});
