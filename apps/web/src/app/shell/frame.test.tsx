import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { NavItem, NavView, SidebarSection } from '@/module-api';
import { setLocalePreference } from '@/lib/i18n';

const h = vi.hoisted(() => ({ navigate: vi.fn(), pathname: '/dashboard', search: {} as Record<string, unknown>, settings: {} as Record<string, unknown> }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, search, children, ...rest }: { to: string; search?: Record<string, string>; children: ReactNode }) => (
    <a href={search && Object.keys(search).length ? `${to}?${new URLSearchParams(search).toString()}` : to} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => h.navigate,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string; search: Record<string, unknown> } }) => unknown }) => select({ location: { pathname: h.pathname, search: h.search } }),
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
    { id: 'chat.channels', nav: '/chat', order: 10, component: () => <a href="/chat/c1">general</a> },
    { id: 'chat.agents.home', nav: '/dashboard', order: 10, component: () => <a href="/chat/d1">Code Reviewer</a> },
  ] satisfies SidebarSection[],
  sidebarCountHooks: [],
  moduleOf: () => undefined,
}));
vi.mock('../SidebarFilters', () => ({ SIDEBAR_PANEL_ID: 'p', SidebarFilters: () => null, SIDEBAR_FILTER_TRIGGER_ID: 't' }));
vi.mock('../status-bar/data', () => ({
  useStatusDashboard: () => ({ data: { limits: { windows: [{ id: 'five_hour', label: '5-hour window', usedPercent: 62, resetsAt: null }] } } }),
}));
vi.mock('@/lib/hooks', () => ({ usePresence: () => 'online', useWsStatus: () => 'open', useWsEvent: () => {} }));
vi.mock('@/lib/ws', () => ({ ws: { on: () => () => {}, stop: vi.fn() } }));
vi.mock('@/lib/auth', () => ({ logout: vi.fn(async () => {}) }));
vi.mock('@/lib/theme', () => ({ useTheme: () => ['system', vi.fn()] }));

const { Rail } = await import('./Rail');
const { SectionPanel } = await import('./SectionPanel');
const { TopBar } = await import('./TopBar');
const { resetPanelGroupsCache } = await import('./panel-groups');
const { HELP_NAV_ITEM, SETTINGS_NAV_ITEM } = await import('./nav');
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
const CHAT: NavItem = { to: '/chat', label: 'Chat', icon: MessageSquare, order: 10, useBadge: () => 3, badgeLabel: (n) => `${n} unread` };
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
  pageHasPanelAction: true,
};
const MARKETPLACE: NavItem = { to: '/marketplace', label: 'Marketplace', icon: Store, order: 60, placement: 'footer', useBadge: () => 2 };

vi.mock('./nav', async (importOriginal) => {
  const real = await importOriginal<typeof import('./nav')>();
  return { ...real, useNavItems: () => [HOME, CHAT, MARKETPLACE, real.HELP_NAV_ITEM, real.SETTINGS_NAV_ITEM] };
});

beforeAll(() => setLocalePreference('en'));
afterAll(() => setLocalePreference('pl'));

function wrap(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe('section rail (D113, D223)', () => {
  beforeEach(() => h.navigate.mockClear());
  afterEach(cleanup);

  it('lists the sections as icons with visible names, the current one marked, a count for unread', () => {
    wrap(<Rail active={HOME} />);
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(nav).getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBe('page');
    const chat = within(nav).getByRole('link', { name: 'Chat: 3 unread' });
    expect(chat.textContent).toBe('Chat3');
    expect(chat.querySelector('[data-rail-count]')?.textContent).toBe('3');
    fireEvent.pointerEnter(chat.parentElement!);
    expect(screen.getByRole('presentation').textContent).toBe('Chat: 3 unread');
  });

  it('ends with Marketplace, Help, Settings, then the account menu', () => {
    wrap(<Rail active={HOME} />);
    const marketplace = screen.getByRole('link', { name: 'Marketplace (2)' });
    const help = screen.getByRole('link', { name: 'Help' });
    const settings = screen.getByRole('link', { name: 'Settings' });
    const account = screen.getByRole('button', { name: 'Account: Ala Smoke' });
    expect(help.getAttribute('href')).toBe('/support');
    expect(marketplace.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(help.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(settings.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('↓ moves from one section to the next', () => {
    wrap(<Rail active={HOME} />);
    const home = screen.getByRole('link', { name: 'Home' });
    home.focus();
    fireEvent.keyDown(home, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Chat: 3 unread' }));
  });

  it('the account menu opens with my profile, which leads to /people/:id', () => {
    wrap(<Rail active={HOME} />);
    fireEvent.click(screen.getByRole('button', { name: 'Account: Ala Smoke' }));
    const first = screen.getAllByRole('menuitem')[0]!;
    expect(first.textContent).toContain('ala@smoke.test');
    fireEvent.click(first);
    expect(h.navigate).toHaveBeenCalledWith({ to: '/people/$userId', params: { userId: 'me' } });
  });
});

describe('section panel (D113)', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    resetPanelGroupsCache();
    h.pathname = '/dashboard';
    h.search = {};
    h.settings = {};
  });

  it('Home: the app icon and Hive5 with the project switcher on the top row, the section heading, the views with counts, the module blocks', () => {
    h.search = { tab: 'inbox' };
    const { container } = wrap(<SectionPanel item={HOME} />);
    const top = container.querySelector('[data-panel-top]')!;
    expect(top.hasAttribute('data-tauri-drag-region')).toBe(true);
    expect(within(top as HTMLElement).getByTestId('app-brand').textContent).toBe('Hive5');
    expect(screen.getByRole('heading', { name: 'Home' })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Home' });
    expect(within(nav).getByRole('link', { name: /Inbox/ }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBeNull();
    expect(within(nav).getByRole('link', { name: 'Needs you 4 items waiting for you' }).textContent).toContain('4');
    expect(within(nav).getByRole('link', { name: 'Code Reviewer' })).toBeTruthy();
    expect(screen.queryByRole('meter')).toBeNull();
  });

  it('Home shows the limits when the status bar does not, and always in the phone drawer (D223)', () => {
    wrap(<SectionPanel item={HOME} drawer />);
    expect(screen.getByRole('meter', { name: /5-hour window/ }).getAttribute('aria-valuenow')).toBe('62');
    cleanup();
    h.settings = { statusBar: { hidden: true } };
    wrap(<SectionPanel item={HOME} />);
    expect(screen.getByRole('meter', { name: /5-hour window/ })).toBeTruthy();
  });

  it('another section: its name as the heading and only its own blocks', () => {
    h.pathname = '/chat';
    wrap(<SectionPanel item={CHAT} />);
    expect(screen.getByRole('heading', { name: 'Chat' })).toBeTruthy();
    expect(screen.getByTestId('app-brand').textContent).toBe('Hive5');
    expect(screen.getByRole('link', { name: 'general' })).toBeTruthy();
    expect(screen.queryByText('Code Reviewer')).toBeNull();
    expect(screen.queryByRole('meter')).toBeNull();
  });

  it('Help lists Support and What’s new', () => {
    h.pathname = '/whats-new';
    wrap(<SectionPanel item={HELP_NAV_ITEM} />);
    expect(screen.getByRole('link', { name: 'Support' }).getAttribute('href')).toBe('/support');
    expect(screen.getByRole('link', { name: "What's new" }).getAttribute('aria-current')).toBe('page');
  });

  it('Settings lists its panels under group headings and marks the open one', () => {
    h.pathname = '/settings';
    h.search = { tab: 'appearance' };
    wrap(<SectionPanel item={SETTINGS_NAV_ITEM} />);
    expect(screen.getByText('Your account')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Appearance' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('href')).toBe('/settings');
  });

  it('marks the Settings panels only an admin can open', () => {
    h.pathname = '/settings';
    h.search = { tab: 'workflows-gate-rules' };
    wrap(<SectionPanel item={SETTINGS_NAV_ITEM} />);
    expect(screen.getByRole('link', { name: 'Gate rules admin' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Appearance' }).textContent).toBe('Appearance');
  });

  it('marks the panel of a section a link points at', () => {
    h.pathname = '/settings';
    h.search = { tab: 'agents-stop-rules' };
    wrap(<SectionPanel item={SETTINGS_NAV_ITEM} />);
    expect(screen.getByRole('link', { name: 'Autonomy and approvals' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('link', { name: 'Stop rules' })).toBeNull();
  });

  it('Settings opens Your account, Agents and Team, folds the other groups and remembers a choice', () => {
    h.pathname = '/settings';
    const { unmount } = wrap(<SectionPanel item={SETTINGS_NAV_ITEM} />);
    expect(screen.getByRole('button', { name: 'Team' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('link', { name: 'Integrations' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Connections' }));
    expect(screen.getByRole('link', { name: 'Integrations' })).toBeTruthy();
    unmount();
    resetPanelGroupsCache();
    wrap(<SectionPanel item={SETTINGS_NAV_ITEM} />);
    expect(screen.getByRole('button', { name: 'Connections' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps the group of the open Settings panel open with nothing to fold', () => {
    h.pathname = '/settings';
    h.search = { tab: 'workflows-gate-rules' };
    localStorage.setItem('hive.panel.groups.me', JSON.stringify({ agents: false }));
    wrap(<SectionPanel item={SETTINGS_NAV_ITEM} />);
    expect(screen.queryByRole('button', { name: 'Agents' })).toBeNull();
    expect(screen.getByRole('link', { name: /Gate rules/ })).toBeTruthy();
  });

  it('shows "+" only where the page has no button of its own', () => {
    h.pathname = '/workflows';
    h.search = { tab: 'runs' };
    const { unmount } = wrap(<SectionPanel item={WORKFLOWS} />);
    expect(screen.queryByRole('button', { name: 'New workflow' })).toBeNull();
    unmount();
    h.pathname = '/workflows/runs/r1';
    wrap(<SectionPanel item={WORKFLOWS} />);
    expect(screen.getByRole('button', { name: 'New workflow' })).toBeTruthy();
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
