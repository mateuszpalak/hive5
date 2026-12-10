import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NavItem, SidebarSection } from '@/module-api';

const h = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => h.navigate,
}));
vi.mock('./session', () => ({
  useSession: () => ({
    user: { id: 'me', name: 'Ala Smoke', email: 'ala@smoke.test', avatarUrl: null },
    org: { id: 'org-1', name: 'Acme' },
    orgs: [{ id: 'org-1', name: 'Acme' }],
    setOrg: vi.fn(),
    settings: {},
    updateSettings: vi.fn(),
  }),
}));
vi.mock('./TopNav', async () => {
  const { LayoutDashboard, LifeBuoy, MessageSquare, Settings, Store } = await import('lucide-react');
  return {
    useNavItems: () => [],
    mainNavItems: () => [
      { to: '/dashboard', label: 'Pulpit', icon: LayoutDashboard, order: 1 },
      { to: '/chat', label: 'Czat', icon: MessageSquare, order: 10, useBadge: () => 3 },
    ],
    footerNavItems: () => [
      { to: '/marketplace', label: 'Marketplace', icon: Store, order: 900, placement: 'footer', useBadge: () => 2 },
      { to: '/support', label: 'Support', icon: LifeBuoy, order: 1010, placement: 'footer' },
      { to: '/settings', label: 'Ustawienia', icon: Settings, order: 1020, placement: 'footer' },
    ],
  };
});
vi.mock('./modules', () => ({
  sidebarSections: [
    { id: 'chat.channels', nav: '/chat', order: 10, component: () => <a href="/chat/c1">ogólny</a> },
    { id: 'chat.dms', nav: '/chat', order: 20, component: () => <a href="/chat/d1">Ola</a> },
  ] satisfies SidebarSection[],
  moduleOf: () => undefined,
}));
vi.mock('./SidebarFilters', () => ({ SIDEBAR_PANEL_ID: 'p', SidebarFilters: () => null, sidebarTabId: () => 't' }));
vi.mock('@/lib/hooks', () => ({ usePresence: () => 'online', useWsStatus: () => 'open', useWsEvent: () => {} }));
vi.mock('@/lib/ws', () => ({ ws: { on: () => () => {}, stop: vi.fn() } }));
vi.mock('@/lib/auth', () => ({ logout: vi.fn(async () => {}) }));
vi.mock('@/lib/theme', () => ({ useTheme: () => ['system', vi.fn()] }));

import { Sidebar } from './Sidebar';

const DASHBOARD: NavItem = { to: '/dashboard', label: 'Pulpit', icon: () => null, order: 1 } as unknown as NavItem;
const CHAT: NavItem = { to: '/chat', label: 'Czat', icon: () => null, order: 10 } as unknown as NavItem;

function renderSidebar({ active = DASHBOARD as NavItem | null, collapsed = false } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Sidebar active={active} collapsed={collapsed} />
    </QueryClientProvider>,
  );
}

describe('<Sidebar> (PLQ-493)', () => {
  beforeEach(() => h.navigate.mockClear());
  afterEach(cleanup);

  it('lists every section by name and nothing below a section without entity lists (D59)', () => {
    renderSidebar();
    const nav = screen.getByRole('navigation', { name: 'Sekcje' });
    const dashboard = within(nav).getByRole('link', { name: 'Pulpit' });
    const chat = within(nav).getByRole('link', { name: /Czat/ });
    expect(dashboard.getAttribute('aria-current')).toBe('page');
    expect(chat.textContent).toContain('3');
    expect(within(nav).queryByRole('group')).toBeNull();
  });

  it('nests Chat’s entity lists right below its row while it is active', () => {
    renderSidebar({ active: CHAT });
    const nav = screen.getByRole('navigation', { name: 'Sekcje' });
    const chat = within(nav).getByRole('link', { name: /Czat/ });
    const marketplace = within(nav).getByRole('link', { name: /Marketplace/ });
    const group = within(nav).getByRole('group', { name: 'Czat' });
    expect(within(group).getByRole('link', { name: 'ogólny' })).toBeTruthy();
    expect(within(group).getByRole('link', { name: 'Ola' })).toBeTruthy();
    // the lists sit between the active row and the next section
    expect(chat.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(group.compareDocumentPosition(marketplace) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('collapsed: icons only (names as accessible labels and tooltips), no entity lists', () => {
    renderSidebar({ active: CHAT, collapsed: true });
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByText('ogólny')).toBeNull();
    expect(screen.getByRole('link', { name: 'Czat (3)' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Marketplace (2)' })).toBeTruthy();
    expect(screen.queryByText('Ala Smoke')).toBeNull();
    fireEvent.pointerEnter(screen.getByRole('link', { name: 'Pulpit' }).parentElement!);
    expect(screen.getByRole('presentation').textContent).toBe('Pulpit');
  });

  it('ends with Marketplace, Support, Ustawienia, then the user menu', () => {
    renderSidebar();
    const marketplace = screen.getByRole('link', { name: /Marketplace/ });
    const support = screen.getByRole('link', { name: 'Support' });
    const settings = screen.getByRole('link', { name: 'Ustawienia' });
    const avatar = screen.getByRole('button', { name: 'Konto: Ala Smoke' });
    expect(marketplace.textContent).toContain('2');
    expect(support.getAttribute('href')).toBe('/support');
    expect(marketplace.compareDocumentPosition(support) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(support.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(settings.compareDocumentPosition(avatar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('↓ moves from one section row to the next', () => {
    renderSidebar({ collapsed: true });
    const dashboard = screen.getByRole('link', { name: 'Pulpit' });
    dashboard.focus();
    fireEvent.keyDown(dashboard, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Czat (3)' }));
  });

  it('the user menu opens with my profile: the name/email header leads to /people/:id (PLQ-467)', () => {
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Konto: Ala Smoke' }));
    const items = screen.getAllByRole('menuitem');
    expect(items[0]?.textContent).toContain('Ala Smoke');
    expect(items[0]?.textContent).toContain('ala@smoke.test');
    expect(items[0]?.textContent).toContain('Mój profil');
    fireEvent.click(items[0]!);
    expect(h.navigate).toHaveBeenCalledWith({ to: '/people/$userId', params: { userId: 'me' } });
  });

  it('the user menu has neither Ustawienia nor the Claude limits (they live in the sidebar and the status bar)', () => {
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Konto: Ala Smoke' }));
    expect(screen.queryByRole('menuitem', { name: /^Ustawienia/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Limity Claude/ })).toBeNull();
  });
});
