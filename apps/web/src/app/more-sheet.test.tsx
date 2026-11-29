import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const nav = vi.hoisted(() => ({ pathname: '/dashboard' }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, params, children, ...rest }: { to: string; params?: Record<string, string>; children: React.ReactNode }) => (
    <a href={params ? to.replace(/\$(\w+)/g, (_, k: string) => params[k] ?? '') : to} {...rest}>
      {children}
    </a>
  ),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: nav.pathname } }),
}));
vi.mock('./session', () => ({ useSession: () => ({ user: { id: 'me', name: 'Ala Smoke', email: 'ala@smoke.test', avatarUrl: null } }) }));
vi.mock('./RightSidebar', () => ({ RightSidebarPhoneButton: () => null }));
vi.mock('./modules', async () => {
  const { Bot, Book, House, MessageSquare, Paperclip, Store, Workflow } = await import('lucide-react');
  const navItems = [
    { to: '/dashboard', label: 'Pulpit', icon: House, order: 1 },
    { to: '/chat', label: 'Czat', icon: MessageSquare, order: 2 },
    { to: '/agents', label: 'Agenci', icon: Bot, order: 3 },
    { to: '/workflows', label: 'Workflow', icon: Workflow, order: 4 },
    { to: '/knowledge', label: 'Wiedza', icon: Book, order: 5 },
    { to: '/files', label: 'Pliki', icon: Paperclip, order: 6 },
    { to: '/marketplace', label: 'Marketplace', icon: Store, order: 900, rail: 'footer' },
  ];
  return { navItems, sectionRoutes: [] };
});

import { BottomNav } from './TopNav';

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
    expect(first?.textContent).toContain('ala@smoke.test');
  });

  it('marks „Więcej” as active on my own profile page', () => {
    nav.pathname = '/people/me';
    render(<BottomNav />);
    expect(screen.getByRole('button', { name: 'Więcej' }).className).toContain('text-accent-hover');
  });
});
