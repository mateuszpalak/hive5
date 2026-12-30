import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const get = vi.fn();
const PROJECT = { id: 'p1', name: 'Płatności' };
let currentProject: typeof PROJECT | null = null;
let settings: Record<string, unknown> = { dashboard: { projectId: 'p-old', widgets: [] } };
let inboxOn = false;
let limitsOnBar = true;
let phone = false;
let tabParam: string | undefined;
const wsHandlers = new Map<string, () => void>();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  PageMenu: (await import('@/app/shell/PageBar')).PageMenu,
  api: { get: (...a: unknown[]) => get(...a) },
  ModuleSlot: () => null,
  useLimitsOnBar: () => limitsOnBar,
  useMediaQuery: () => phone,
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
  useRouterState: () => tabParam,
  useNavigate: () => vi.fn(),
  Link: ({ children, to, search: _s, ...rest }: { children: ReactNode; to: string; search?: unknown }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('./SetupCard', () => ({ SetupCard: () => <p>pierwsze kroki</p> }));
vi.mock('./InboxView', () => ({ InboxView: ({ lead }: { lead?: ReactNode }) => <div data-testid="inbox">{lead}</div> }));
vi.mock('./DashboardGrid', () => ({
  DashboardGrid: ({ lead, after, render: draw }: { lead?: ReactNode; after?: ReactNode; render: (id: 'limits') => ReactNode }) => (
    <div data-testid="grid">
      <div data-testid="limits">{draw('limits')}</div>
      {lead}
      {after}
    </div>
  ),
}));

import { ACTIVITY_STEP, ActivityWidget, DashboardPage } from './DashboardPage';
import { WIDGETS } from './logic';
import { dashboardDataSchema, inboxCountResponseSchema } from '@hive/contracts';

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
  limitsOnBar = true;
  phone = false;
  tabParam = undefined;
  localStorage.clear();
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
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/dashboard', dashboardDataSchema, { query: {} }));
    expect(get).not.toHaveBeenCalledWith('/api/dashboard', dashboardDataSchema, { query: { projectId: 'p-old' } });
  });

  it('follows the project chosen in the top bar', async () => {
    currentProject = PROJECT;
    get.mockResolvedValue(data);
    renderPage();
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/dashboard', dashboardDataSchema, { query: { projectId: 'p1' } }));
  });
});

describe('Limits are shown once (PLQ-974)', () => {
  const limits = async () => {
    get.mockResolvedValue({ ...data, limits: null, teamLimits: null });
    renderPage();
    await screen.findByTestId('grid');
    return screen.getByTestId('limits').textContent;
  };

  it('leaves them to the status bar', async () => {
    expect(await limits()).toBe('');
  });

  it('shows them on Home when the bar does not, and on a phone, which has no bar', async () => {
    limitsOnBar = false;
    expect(await limits()).toContain('Limity nieznane');
    cleanup();
    limitsOnBar = true;
    phone = true;
    expect(await limits()).toContain('Limity nieznane');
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
    expect(get).toHaveBeenCalledWith('/api/dashboard/inbox/count', inboxCountResponseSchema, { query: { projectId: 'p1' } });
    get.mockImplementation(route(0));
    wsHandlers.get('inbox.changed')!();
    await waitFor(() => expect(inboxTab().textContent).not.toMatch(/\d/));
  });

  it('caps the badge at 99+', async () => {
    inboxOn = true;
    get.mockImplementation(route(250));
    renderPage();
    await waitFor(() => expect(inboxTab().textContent).toContain('99+'));
  });

  it('without the Inbox preview: no Inbox tab and no count request', async () => {
    get.mockResolvedValue(data);
    renderPage();
    await screen.findByTestId('grid');
    expect(screen.queryByRole('tab', { name: /Skrzynka/ })).toBeNull();
    expect(get).not.toHaveBeenCalledWith('/api/dashboard/inbox/count', inboxCountResponseSchema, expect.anything());
  });
});

describe('First steps stay on Home (PLQ-946)', () => {
  it('shows the card on Home', async () => {
    get.mockResolvedValue(data);
    renderPage();
    expect((await screen.findByTestId('grid')).textContent).toContain('pierwsze kroki');
  });

  it('shows no card in the Inbox', () => {
    inboxOn = true;
    tabParam = 'inbox';
    get.mockResolvedValue(data);
    renderPage();
    expect(screen.getByTestId('inbox').textContent).toBe('');
    expect(screen.queryByText('pierwsze kroki')).toBeNull();
  });
});

describe('Recent activity is bounded (D108)', () => {
  const fold = () => screen.getByRole('button', { name: 'Ostatnia aktywność' });
  const items = Array.from({ length: 20 }, (_, i) => ({
    key: `a${i}`,
    kind: 'task_done' as const,
    title: `Done ${i}`,
    at: new Date(Date.UTC(2026, 11, 12, 12) - i * 60_000).toISOString(),
    link: `/tasks/${i}`,
  }));

  it(`shows ${ACTIVITY_STEP} items and "show more" adds ${ACTIVITY_STEP} at a time`, () => {
    render(<ActivityWidget items={items as never} />);
    fireEvent.click(fold());
    expect(screen.getAllByRole('link')).toHaveLength(ACTIVITY_STEP);
    fireEvent.click(screen.getByRole('button', { name: `Pokaż ${ACTIVITY_STEP} więcej` }));
    expect(screen.getAllByRole('link')).toHaveLength(2 * ACTIVITY_STEP);
    fireEvent.click(screen.getByRole('button', { name: 'Pokaż 4 więcej' }));
    expect(screen.getAllByRole('link')).toHaveLength(20);
    expect(screen.queryByRole('button', { name: /więcej/ })).toBeNull();
  });

  it('starts folded, and the line says how many events there are and how many failed (PLQ-946)', () => {
    render(<ActivityWidget items={[{ ...items[0], status: 'failed' }, ...items.slice(1)] as never} />);
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.getByText('20 zdarzeń')).toBeTruthy();
    expect(screen.getByText('1 nieudane')).toBeTruthy();
  });

  it('stays open for the person who opened it (PLQ-946)', () => {
    render(<ActivityWidget items={items as never} />);
    fireEvent.click(fold());
    cleanup();
    render(<ActivityWidget items={items as never} />);
    expect(fold().getAttribute('aria-expanded')).toBe('true');
  });
});
