import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { NavItem, NavView, SidebarSection } from '@/module-api';
import { setLocalePreference } from '@/lib/i18n';

const LIMITS = vi.hoisted(() => ({ used: 62 }));
const h = vi.hoisted(() => ({ navigate: vi.fn(), push: vi.fn(), pathname: '/dashboard', search: {} as Record<string, unknown>, settings: {} as Record<string, unknown> }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, search, children, ...rest }: { to: string; search?: Record<string, string>; children: ReactNode }) => (
    <a href={search && Object.keys(search).length ? `${to}?${new URLSearchParams(search).toString()}` : to} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => h.navigate,
  useRouter: () => ({ history: { push: h.push } }),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string; href: string; search: Record<string, unknown> } }) => unknown }) =>
    select({ location: { pathname: h.pathname, search: h.search, href: h.pathname } }),
}));
vi.mock('../session', () => ({
  useSession: () => ({
    user: { id: 'me', name: 'Ala Smoke', email: 'ala@smoke.test', avatarUrl: null },
    org: { id: 'org-1', name: 'Acme', role: 'owner' },
    orgs: [{ id: 'org-1', name: 'Acme', role: 'owner' }],
    projects: [],
    project: null,
    setOrg: vi.fn(),
    setProject: vi.fn(),
    hasRole: () => true,
    settings: h.settings,
    updateSettings: vi.fn(),
  }),
}));
vi.mock('../modules', () => ({
  navItems: [],
  sectionRoutes: [],
  settingsSections: [
    { id: 'workflows-gate-rules', panel: 'workflows-gate-rules', label: 'Gate rules', hint: 'Who approves gates', scope: 'org', order: 1, minRole: 'admin', component: () => null },
    { id: 'agents-stop-rules', panel: 'agent-safety', label: 'Stop rules', hint: 'What always stops', scope: 'org', order: 2, component: () => null },
    { id: 'a2a', panel: 'integrations', label: 'A2A agents', hint: 'Remote agents', scope: 'org', order: 3, component: () => null },
  ],
  sidebarSections: [
    { id: 'chat.channels', nav: '/chat', order: 10, show: 'always', component: () => <a href="/chat/c1">general</a> },
    { id: 'workflows.recent-runs', nav: '/workflows', order: 10, show: 'detail', component: () => <a href="/workflows/runs/r1">Bugfix run</a> },
  ] satisfies SidebarSection[],
  sidebarCountHooks: [],
  moduleOf: () => undefined,
}));
vi.mock('../SidebarFilters', () => ({ SidebarFilters: () => null }));
vi.mock('../status-bar/StatusBar', () => ({ StatusBar: () => null }));
vi.mock('../status-bar/data', () => ({
  useStatusDashboard: () => ({ data: { limits: { windows: [{ id: 'five_hour', label: '5-hour window', usedPercent: LIMITS.used, resetsAt: null }] } } }),
}));
vi.mock('@/lib/hooks', () => ({ usePresence: () => 'online', useWsStatus: () => 'open', useWsEvent: () => {} }));
vi.mock('@/lib/ws', () => ({ ws: { on: () => () => {}, stop: vi.fn() } }));
vi.mock('@/lib/auth', () => ({ logout: vi.fn(async () => {}) }));
vi.mock('@/lib/theme', () => ({ useTheme: () => ['system', vi.fn()] }));

const { Sidebar } = await import('./Sidebar');
const { useRememberPlace } = await import('./SettingsMenu');
const { TopBar } = await import('./TopBar');
const { resetPanelGroupsCache } = await import('./panel-groups');
const { SETTINGS_NAV_ITEM } = await import('./nav');
const { LayoutDashboard, MessageSquare, Store } = await import('lucide-react');

const HOME: NavItem = {
  to: '/dashboard',
  label: 'Home',
  icon: LayoutDashboard,
  order: 1,
  useViews: (): NavView[] => [
    { id: 'overview', label: 'Overview', to: '/dashboard' },
    { id: 'inbox', label: 'Inbox', to: '/dashboard', search: { tab: 'inbox' }, count: 12 },
    { id: 'needs', label: 'Needs you', to: '/dashboard', search: { tab: 'needs' }, count: 4, countLabel: '4 items waiting for you', waiting: true },
  ],
};
const CHAT: NavItem = { to: '/chat', label: 'Chat', icon: MessageSquare, order: 10, menuPlacement: 'section', useViews: () => [{ id: 'people', label: 'People', to: '/chat/people' }] };
const WORKFLOWS: NavItem = {
  to: '/workflows',
  label: 'Workflows',
  icon: MessageSquare,
  order: 30,
  useViews: (): NavView[] => [
    { id: 'workflows', label: 'Definitions', to: '/workflows' },
    { id: 'runs', label: 'Runs', to: '/workflows', search: { tab: 'runs' }, match: ['/workflows/runs'] },
  ],
  panelAction: () => <button type="button">New workflow</button>,
  useBadge: () => 3,
  badgeTone: 'waiting',
  badgeLabel: (n) => `${n} waiting`,
};
const FILES: NavItem = { to: '/files', label: 'Files', icon: Store, order: 55, menuPlacement: 'more' };
const MARKETPLACE: NavItem = { to: '/marketplace', label: 'Marketplace', icon: Store, order: 60, placement: 'footer', useBadge: () => 2 };

vi.mock('./nav', async (importOriginal) => {
  const real = await importOriginal<typeof import('./nav')>();
  return { ...real, useNavItems: () => [HOME, CHAT, WORKFLOWS, FILES, MARKETPLACE, real.HELP_NAV_ITEM, real.SETTINGS_NAV_ITEM] };
});

beforeAll(() => setLocalePreference('en'));
afterAll(() => setLocalePreference('pl'));

function wrap(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

function reset() {
  cleanup();
  localStorage.clear();
  resetPanelGroupsCache();
  h.pathname = '/dashboard';
  h.search = {};
  h.settings = {};
  h.navigate.mockClear();
  h.push.mockClear();
}

describe('one menu (D236)', () => {
  afterEach(reset);
  const sections = () => screen.getByRole('navigation', { name: 'Sections' });

  it('lists the sections by name, marks the open one and says what waits', () => {
    wrap(<Sidebar active={HOME} />);
    expect(within(sections()).getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBe('page');
    const workflows = within(sections()).getByRole('link', { name: 'Workflows: 3 waiting' });
    expect(workflows.getAttribute('aria-current')).toBeNull();
    expect(workflows.querySelector('[data-menu-count]')?.className).toContain('bg-waiting');
    expect(within(sections()).queryByRole('link', { name: 'Overview' })).toBeNull();
  });

  it('always shows the channels and the views of Chat, on every page', () => {
    wrap(<Sidebar active={HOME} />);
    const chat = screen.getByRole('region', { name: 'Chat' });
    expect(within(chat).getByRole('link', { name: 'general' })).toBeTruthy();
    expect(within(chat).getByRole('link', { name: 'People' })).toBeTruthy();
  });

  it('More is folded, remembers a choice and opens by itself on one of its sections', () => {
    const more = () => within(sections()).getByRole('button', { name: 'More' });
    const { unmount } = wrap(<Sidebar active={HOME} />);
    expect(more().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Files' })).toBeNull();
    fireEvent.click(more());
    expect(screen.getByRole('link', { name: 'Files' })).toBeTruthy();
    unmount();
    resetPanelGroupsCache();
    wrap(<Sidebar active={HOME} />);
    expect(more().getAttribute('aria-expanded')).toBe('true');
    reset();
    wrap(<Sidebar active={FILES} />);
    expect(screen.getByRole('link', { name: 'Files' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(more());
    expect(more().getAttribute('aria-expanded')).toBe('true');
  });

  it('adds the list of a section only on its detail pages', () => {
    h.pathname = '/workflows';
    const { unmount } = wrap(<Sidebar active={WORKFLOWS} />);
    expect(screen.queryByRole('link', { name: 'Bugfix run' })).toBeNull();
    unmount();
    h.pathname = '/workflows/runs/r1';
    wrap(<Sidebar active={WORKFLOWS} />);
    expect(screen.getByRole('link', { name: 'Bugfix run' })).toBeTruthy();
  });

  it('↓ moves from one row to the next', () => {
    wrap(<Sidebar active={HOME} />);
    const home = screen.getByRole('link', { name: 'Home' });
    home.focus();
    fireEvent.keyDown(home, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Workflows: 3 waiting' }));
  });

  it('ends with the account, Marketplace, Help and Settings', () => {
    wrap(<Sidebar active={HOME} />);
    const order = [
      screen.getByRole('button', { name: 'Account: Ala Smoke' }),
      screen.getByRole('link', { name: 'Marketplace (2)' }),
      screen.getByRole('button', { name: 'Help' }),
      screen.getByRole('link', { name: 'Settings' }),
    ];
    for (const [i, el] of order.slice(1).entries()) expect(order[i]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Help opens Support, What’s new and the shortcuts', () => {
    wrap(<Sidebar active={HOME} />);
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Support', "What's new", 'Keyboard shortcuts', 'First steps']);
    fireEvent.click(screen.getByRole('menuitem', { name: "What's new" }));
    expect(h.navigate).toHaveBeenCalledWith({ to: '/whats-new' });
  });

  it('the account menu opens with my profile, which leads to /people/:id', () => {
    wrap(<Sidebar active={HOME} />);
    fireEvent.click(screen.getByRole('button', { name: 'Account: Ala Smoke' }));
    const first = screen.getAllByRole('menuitem')[0]!;
    expect(first.textContent).toContain('ala@smoke.test');
    fireEvent.click(first);
    expect(h.navigate).toHaveBeenCalledWith({ to: '/people/$userId', params: { userId: 'me' } });
  });

  it('the app name and the project switcher are on the top row, which drags the window', () => {
    const { container } = wrap(<Sidebar active={HOME} />);
    const top = container.querySelector('[data-panel-top]')!;
    expect(top.hasAttribute('data-tauri-drag-region')).toBe(true);
    expect(within(top as HTMLElement).getByTestId('app-brand').textContent).toBe('Hive5');
  });

  it('shows the limits as full meters in the phone drawer and when the status items are off', () => {
    wrap(<Sidebar active={HOME} drawer />);
    expect(screen.getByRole('meter', { name: /5-hour window/ }).getAttribute('aria-valuenow')).toBe('62');
    cleanup();
    h.settings = { statusBar: { hidden: true } };
    wrap(<Sidebar active={HOME} />);
    expect(screen.getByRole('meter', { name: /5-hour window/ })).toBeTruthy();
  });
});

describe('a limit that is running out (D236)', () => {
  afterEach(() => {
    reset();
    LIMITS.used = 62;
  });

  it('is said at the top of the menu, above Search, and leads to the AI accounts', () => {
    LIMITS.used = 91;
    const { container } = wrap(<Sidebar active={HOME} />);
    const warning = container.querySelector('[data-limit-warning]')!;
    expect(warning.textContent).toContain('91%');
    expect(warning.getAttribute('href')).toBe('/settings?tab=ai-accounts');
    expect(warning.compareDocumentPosition(screen.getByRole('button', { name: 'Search and go' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is not shown while there is enough left', () => {
    const { container } = wrap(<Sidebar active={HOME} />);
    expect(container.querySelector('[data-limit-warning]')).toBeNull();
  });
});

describe('Settings in the menu (D236)', () => {
  beforeEach(() => {
    h.pathname = '/settings';
  });
  afterEach(reset);
  const open = () => wrap(<Sidebar active={SETTINGS_NAV_ITEM} />);

  it('replaces the sections with its panels and a way back', () => {
    h.search = { tab: 'appearance' };
    open();
    expect(screen.queryByRole('navigation', { name: 'Sections' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Appearance' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('href')).toBe('/settings');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(h.push).toHaveBeenCalledWith('/dashboard');
  });

  it('goes back to the page Settings was opened from', () => {
    const { rerender } = renderHook(({ item }: { item: NavItem }) => useRememberPlace(item), { initialProps: { item: WORKFLOWS } });
    h.pathname = '/workflows/runs/r1';
    rerender({ item: WORKFLOWS });
    h.pathname = '/settings';
    rerender({ item: SETTINGS_NAV_ITEM });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(h.push).toHaveBeenCalledWith('/workflows/runs/r1');
  });

  it('marks the panels only an admin can open', () => {
    h.search = { tab: 'workflows-gate-rules' };
    open();
    expect(screen.getByRole('link', { name: 'Gate rules admin' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Appearance' }).textContent).toBe('Appearance');
  });

  it('marks the panel of a section a link points at', () => {
    h.search = { tab: 'agents-stop-rules' };
    open();
    expect(screen.getByRole('link', { name: 'Autonomy and approvals' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('link', { name: 'Stop rules' })).toBeNull();
  });

  it('opens Your account, Agents and Team, folds the other groups and remembers a choice', () => {
    const { unmount } = open();
    expect(screen.getByRole('button', { name: 'Team' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('link', { name: 'Integrations' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Connections' }));
    expect(screen.getByRole('link', { name: 'Integrations' })).toBeTruthy();
    unmount();
    resetPanelGroupsCache();
    open();
    expect(screen.getByRole('button', { name: 'Connections' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps the group of the open panel open with nothing to fold', () => {
    h.search = { tab: 'workflows-gate-rules' };
    localStorage.setItem('hive.panel.groups.me', JSON.stringify({ agents: false }));
    open();
    expect(screen.queryByRole('button', { name: 'Agents' })).toBeNull();
    expect(screen.getByRole('link', { name: /Gate rules/ })).toBeTruthy();
  });
});

describe('breadcrumb in the top bar', () => {
  afterEach(() => {
    cleanup();
    h.pathname = '/dashboard';
    h.search = {};
    h.settings = {};
  });
  const crumb = (collapsed: boolean) => {
    wrap(<TopBar item={WORKFLOWS} collapsed={collapsed} onTogglePanel={() => {}} />);
    return screen.getByRole('navigation', { name: 'You are here' });
  };

  it('is only read out on a view of the section, where the panel and the title already say it', () => {
    h.pathname = '/workflows';
    h.search = { tab: 'runs' };
    const nav = crumb(false);
    expect(nav.className).toBe('sr-only');
    expect(nav.textContent).toBe('Workflows / Runs');
    expect(within(nav).queryByRole('link')).toBeNull();
  });

  it('is visible while the panel is collapsed', () => {
    h.pathname = '/workflows';
    expect(within(crumb(true)).getByRole('link', { name: 'Workflows' })).toBeTruthy();
  });

  it('is the way back on a detail page', () => {
    h.pathname = '/workflows/runs/r1';
    expect(within(crumb(false)).getByRole('link', { name: 'Workflows' }).getAttribute('href')).toBe('/workflows');
  });
});
