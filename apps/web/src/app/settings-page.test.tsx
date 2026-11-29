import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import type { WebModule } from '@/module-api';

const nav = vi.hoisted(() => ({ search: {} as Record<string, unknown> }));
const session = vi.hoisted(() => ({ updateSettings: vi.fn(async () => {}), settings: {} as Record<string, unknown>, role: 'member' }));

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/settings', search: nav.search } }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(async () => ({ features: [], tokens: [], members: [], projects: [] })), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  ApiError: class extends Error {},
}));
vi.mock('./session', () => ({
  useSession: () => ({
    user: { id: 'me', name: 'Ja', email: 'ja@acme.example', avatarUrl: null },
    org: { id: 'org-1', name: 'Acme', role: session.role },
    orgs: [],
    projects: [],
    project: null,
    settings: session.settings,
    hasRole: (r: string) => r === 'member' || session.role === 'admin',
    setOrg: vi.fn(),
    setProject: vi.fn(),
    updateSettings: session.updateSettings,
  }),
}));
vi.mock('./modules', () => {
  const modules: WebModule[] = [
    {
      id: 'chat',
      settingsCards: [
        { id: 'chat.levels', slot: 'notifications', order: 10, component: () => <p>Poziomy powiadomień kanałów</p> },
        { id: 'chat.admin', slot: 'notifications', order: 20, minRole: 'admin', component: () => <p>Karta admina</p> },
        {
          id: 'chat.broken',
          slot: 'notifications',
          order: 30,
          component: () => {
            throw new Error('boom');
          },
        },
      ],
    },
    { id: 'zz', settingsCards: [{ id: 'zz.first', slot: 'notifications', order: 10, component: () => <p>Druga karta</p> }] },
  ];
  return {
    webModules: modules,
    navItems: [],
    sidebarSections: [],
    settingsPanels: [{ id: 'integrations', label: 'Integracje', icon: Bell, order: 10, component: () => <p>Panel integracji</p> }],
    moduleProviders: [],
    moduleBackgrounds: [],
  };
});

import { SettingsPage } from './SettingsPage';
import { collectSettingsCards } from './settings-cards';

afterEach(() => {
  cleanup();
  nav.search = {};
  session.role = 'member';
  session.updateSettings.mockClear();
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SettingsPage />
    </QueryClientProvider>,
  );
}

describe('settings page', () => {
  it('groups the sections and opens the tab from ?tab=', () => {
    nav.search = { tab: 'notifications' };
    renderPage();
    const sideNav = screen.getByRole('navigation', { name: 'Sekcje ustawień' });
    expect(sideNav.textContent).toContain('Twoje konto');
    expect(sideNav.textContent).toContain('Integracje');
    expect(screen.getByText('Co ma mnie powiadamiać')).toBeTruthy();
    expect(screen.getByText('Na tym urządzeniu')).toBeTruthy();
  });

  it('renders module cards in their slot, respects roles and isolates a broken card', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    nav.search = { tab: 'notifications' };
    renderPage();
    const texts = [...document.querySelectorAll('p')].map((p) => p.textContent);
    expect(texts.indexOf('Poziomy powiadomień kanałów')).toBeLessThan(texts.indexOf('Druga karta'));
    expect(screen.queryByText('Karta admina')).toBeNull();
    expect(screen.getByText('Nie udało się wyświetlić tej sekcji ustawień.')).toBeTruthy();
  });

  it('saves notification kinds as a whole object', () => {
    session.settings = { notifications: { dms: false } };
    nav.search = { tab: 'notifications' };
    renderPage();
    fireEvent.click(screen.getByRole('switch', { name: 'Wzmianki: wyłącz' }));
    expect(session.updateSettings).toHaveBeenCalledWith({ notifications: { dms: false, mentions: false } });
    expect(screen.getByRole('switch', { name: 'Wiadomości prywatne: włącz' }).getAttribute('aria-checked')).toBe('false');
    session.settings = {};
  });

  it('switches sections from the side navigation', () => {
    renderPage();
    fireEvent.click(screen.getAllByRole('button', { name: 'Integracje' }).find((el) => el.closest('nav'))!);
    expect(screen.getByText('Panel integracji')).toBeTruthy();
    expect(window.location.search).toContain('tab=integrations');
  });

  it('keeps the theme picker only in Wygląd; the overview shows the choice and links there', () => {
    renderPage();
    expect(screen.queryByRole('radiogroup', { name: 'Motyw' })).toBeNull();
    const link = screen.getAllByRole('button').find((el) => !el.closest('nav') && el.textContent?.includes('Wygląd'))!;
    expect(link.textContent).toContain('Motyw: systemowy');
    fireEvent.click(link);
    expect(window.location.search).toContain('tab=appearance');
    fireEvent.click(screen.getByRole('radio', { name: 'Ciemny' }));
    expect(session.updateSettings).toHaveBeenCalledWith({ theme: 'dark' });
    expect(screen.getAllByRole('radiogroup', { name: 'Motyw' })).toHaveLength(1);
    localStorage.removeItem('hive.theme');
  });
});

describe('collectSettingsCards', () => {
  it('sorts by order, then module id', () => {
    const C = () => null;
    const cards = collectSettingsCards(
      [
        { id: 'b', settingsCards: [{ id: 'b1', slot: 'app', order: 5, component: C }] },
        {
          id: 'a',
          settingsCards: [
            { id: 'a1', slot: 'app', order: 5, component: C },
            { id: 'a0', slot: 'profile', order: 1, component: C },
          ],
        },
      ],
      'app',
    );
    expect(cards.map((c) => c.id)).toEqual(['a1', 'b1']);
  });
});
