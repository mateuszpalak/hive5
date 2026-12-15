import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const session = vi.hoisted(() => ({ updateSettings: vi.fn(async () => {}) }));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/lib/hooks', () => ({ usePresence: () => 'online' }));
vi.mock('./session', () => ({
  useSession: () => ({
    user: { id: 'me', name: 'Ala Smoke', email: 'ala@smoke.test', avatarUrl: null },
    org: { id: 'org-1', name: 'Acme' },
    orgs: [{ id: 'org-1', name: 'Acme' }],
    setOrg: vi.fn(),
    settings: {},
    updateSettings: session.updateSettings,
  }),
}));

import { UserMenu } from './UserMenu';

afterEach(() => {
  cleanup();
  session.updateSettings.mockClear();
  localStorage.removeItem('hive.theme');
  document.documentElement.classList.remove('dark');
});

function openMenu() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UserMenu />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Ala Smoke/ }));
}

describe('account menu (PLQ-725)', () => {
  it('shows sign out as an ordinary ink row with an icon: signing out is not destructive', () => {
    openMenu();
    const signOut = screen.getByRole('menuitem', { name: 'Wyloguj' });
    expect(signOut.className).toContain('text-ink');
    expect(signOut.className).not.toContain('text-danger');
    expect(signOut.querySelector('svg')).not.toBeNull();
  });
});

describe('account menu theme (PLQ-598)', () => {
  it('saves the theme in the user settings, like Settings → Appearance, so a reload keeps it', () => {
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Ciemny/ }));
    expect(session.updateSettings).toHaveBeenCalledWith({ theme: 'dark' });
    expect(localStorage.getItem('hive.theme')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('saves "system" too', () => {
    localStorage.setItem('hive.theme', 'dark');
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Systemowy' }));
    expect(session.updateSettings).toHaveBeenCalledWith({ theme: 'system' });
  });
});
