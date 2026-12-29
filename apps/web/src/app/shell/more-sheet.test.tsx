import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const nav = vi.hoisted(() => ({ pathname: '/dashboard' }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, params, children, ...rest }: { to: string; params?: Record<string, string>; children: React.ReactNode }) => (
    <a href={params ? to.replace(/\$(\w+)/g, (_, k: string) => params[k] ?? '') : to} {...rest}>
      {children}
    </a>
  ),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: nav.pathname, search: {} } }),
}));
vi.mock('../session', () => ({
  useSession: () => ({
    user: { id: 'me', name: 'Ala Smoke', email: 'ala@smoke.test', avatarUrl: null },
    org: { id: 'o1', name: 'Acme', role: 'owner' },
    orgs: [{ id: 'o1', name: 'Acme', role: 'owner' }],
    projects: [],
    project: null,
    setOrg: vi.fn(),
    setProject: vi.fn(),
    hasRole: () => true,
  }),
}));
vi.mock('../status-bar/data', () => ({ useStatusDashboard: () => ({ data: undefined }) }));
vi.mock('../modules', async () => {
  const { Bot, Book, House, MessageSquare, Paperclip, Store, Workflow } = await import('lucide-react');
  const navItems = [
    { to: '/dashboard', label: 'Pulpit', icon: House, order: 1 },
    { to: '/chat', label: 'Czat', icon: MessageSquare, order: 2 },
    { to: '/agents', label: 'Agenty', icon: Bot, order: 3 },
    { to: '/workflows', label: 'Workflow', icon: Workflow, order: 4 },
    { to: '/knowledge', label: 'Wiedza', icon: Book, order: 5 },
    { to: '/files', label: 'Pliki', icon: Paperclip, order: 6 },
    { to: '/marketplace', label: 'Marketplace', icon: Store, order: 900, placement: 'footer' },
  ];
  return { navItems, sectionRoutes: [], settingsSections: [], sidebarSections: [], moduleOf: () => undefined };
});

import { BottomNav } from './BottomNav';

describe('phone „Więcej” sheet (PLQ-467)', () => {
  afterEach(() => {
    cleanup();
    nav.pathname = '/dashboard';
  });

  it('starts with my profile row, which links to /people/:id', () => {
    render(<BottomNav />);
    fireEvent.click(screen.getByRole('button', { name: 'Więcej' }));
    const sheet = screen.getByRole('dialog', { name: 'Więcej' });
    const first = sheet.querySelector('a');
    expect(first?.getAttribute('aria-label')).toBe('Mój profil: Ala Smoke');
    expect(first?.getAttribute('href')).toBe('/people/me');
    expect(first?.textContent).toContain('Właściciel · Acme · Wszystkie projekty');
    expect(within(sheet).getByRole('button', { name: 'Przełącz organizację albo projekt' })).toBeTruthy();
  });

  it('lists the other sections, Marketplace, Settings and Help’s pages as tiles', () => {
    render(<BottomNav />);
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/dashboard', '/chat', '/agents', '/workflows']);
    fireEvent.click(screen.getByRole('button', { name: 'Więcej' }));
    const sheet = screen.getByRole('dialog', { name: 'Więcej' });
    const tiles = [...sheet.querySelectorAll('li a')].map((a) => a.getAttribute('href'));
    expect(tiles).toEqual(['/knowledge', '/files', '/marketplace', '/support', '/whats-new', '/settings']);
  });

  it('marks „Więcej” as active on my own profile page', () => {
    nav.pathname = '/people/me';
    render(<BottomNav />);
    expect(screen.getByRole('button', { name: 'Więcej' }).className).toContain('text-ink');
  });

  it('hides the bottom tab bar while the on-screen keyboard is up and brings it back on blur', () => {
    const vv = Object.assign(new EventTarget(), { height: 844, scale: 1 });
    const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    try {
      const { container } = render(
        <>
          <textarea aria-label="composer" />
          <BottomNav />
        </>,
      );
      const bar = container.querySelector('[data-bottom-nav]')!;
      expect(bar.className).not.toMatch(/(^| )hidden/);
      act(() => screen.getByRole('textbox', { name: 'composer' }).focus());
      act(() => {
        vv.height = 500;
        vv.dispatchEvent(new Event('resize'));
      });
      expect(bar.className).toMatch(/(^| )hidden/);
      act(() => screen.getByRole('textbox', { name: 'composer' }).blur());
      expect(bar.className).not.toMatch(/(^| )hidden/);
    } finally {
      if (original) Object.defineProperty(window, 'visualViewport', original);
      else delete (window as { visualViewport?: unknown }).visualViewport;
    }
  });
});
