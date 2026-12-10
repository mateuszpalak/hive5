import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import type { WebModule } from '@/module-api';

const nav = vi.hoisted(() => ({ search: {} as Record<string, unknown> }));
const session = vi.hoisted(() => ({ updateSettings: vi.fn(async () => {}), settings: {} as Record<string, unknown>, role: 'member' }));

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/settings', search: nav.search } }),
  useNavigate: () => (opts: { search: Record<string, unknown> }) => {
    nav.search = opts.search;
  },
  // NavTabs: a link that "navigates" by setting the search
  Link: ({ children, search, to, ...rest }: { children: React.ReactNode; search?: Record<string, unknown>; to: string } & Record<string, unknown>) => (
    <a {...rest} href={to} data-search={JSON.stringify(search)} onClick={() => (nav.search = search ?? {})}>
      {children}
    </a>
  ),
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
    moduleOf: () => undefined,
    navItems: [],
    sectionRoutes: [],
    sidebarSections: [],
    settingsPanels: [{ id: 'integrations', label: 'Integracje', icon: Bell, order: 10, component: () => <p>Panel integracji</p> }],
    moduleProviders: [],
    moduleBackgrounds: [],
  };
});

import { SettingsPage, settingsPanelDefs } from './SettingsPage';
import { collectSettingsCards } from './settings-cards';
import { setLocalePreference } from '@/lib/i18n';
import { api } from '@/lib/api';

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
  it('opens the tab from ?tab=', () => {
    nav.search = { tab: 'notifications' };
    renderPage();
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

  it('switches sections through the tabs (D59): a group tab opens its first panel through ?tab=', () => {
    const { rerender } = renderPage();
    fireEvent.click(screen.getByRole('tab', { name: 'Integracje' }));
    expect(nav.search).toEqual({ tab: 'integrations' });
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsPage />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Panel integracji')).toBeTruthy();
  });

  it('shows the groups as the tab bar and the open group panels as a second row, marking the open ones', () => {
    nav.search = { tab: 'notifications' };
    renderPage();
    const [groups, panels] = screen.getAllByRole('tablist');
    expect(within(groups!).getByRole('tab', { name: 'Twoje konto' }).getAttribute('aria-selected')).toBe('true');
    expect(within(groups!).getByRole('tab', { name: 'Integracje' }).getAttribute('aria-selected')).toBe('false');
    expect(within(panels!).getByRole('tab', { name: 'Powiadomienia' }).getAttribute('aria-selected')).toBe('true');
    expect(within(panels!).getByRole('tab', { name: 'Wygląd' }).getAttribute('aria-selected')).toBe('false');
    expect(within(panels!).queryByRole('tab', { name: 'Integracje' })).toBeNull();
  });

  it('shows the role as a neutral chip in the „Twój profil” header (PLQ-468)', () => {
    session.role = 'owner';
    renderPage();
    const chip = screen.getByText(/Właściciel · Acme/);
    expect(chip.getAttribute('data-tone')).toBe('neutral');
    expect(chip.querySelector('svg')).toBeTruthy(); // the role icon
    // a flat section (D69): the heading, then the form in the faint well; the chip sits in the section
    const section = screen.getByRole('heading', { name: 'Twój profil' }).closest('section')!;
    expect(section.contains(chip)).toBe(true);
    expect(section.querySelector('form')?.className).toContain('bg-fill');
    expect(screen.getAllByText(/Właściciel · Acme/)).toHaveLength(1); // no separate role card any more
    expect(screen.getByText('ja@acme.example')).toBeTruthy();
  });

  it('keeps the theme picker only in Appearance; the overview shows the choice and links there', () => {
    const { rerender } = renderPage();
    expect(screen.queryByRole('radiogroup', { name: 'Motyw' })).toBeNull();
    const link = screen.getAllByRole('button').find((el) => !el.closest('nav') && el.textContent?.includes('Wygląd'))!;
    // a grouped-list row (D69): the meta sits next to the row's stretched button, in the same row
    expect(link.closest('li')!.textContent).toContain('Motyw: systemowy');
    fireEvent.click(link);
    expect(nav.search).toEqual({ tab: 'appearance' });
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsPage />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Ciemny' }));
    expect(session.updateSettings).toHaveBeenCalledWith({ theme: 'dark' });
    expect(screen.getAllByRole('radiogroup', { name: 'Motyw' })).toHaveLength(1);
    localStorage.removeItem('hive.theme');
  });
});

describe('API tokens (D63, D69)', () => {
  it('shows an empty list with one button; the token is created in a dialog form', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ token: 'hive_secret' });
    nav.search = { tab: 'tokens' };
    renderPage();
    const empty = await screen.findByText('Brak tokenów.');
    expect(empty.closest('[data-list-empty]')).toBeTruthy();
    // no inline form any more: the only way in is the button in the empty state
    expect(screen.queryByPlaceholderText('Nazwa, np. Laptop, Claude Code')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz token' }));
    const dialog = screen.getByRole('dialog', { name: 'Utwórz token API' });
    const submit = within(dialog).getByRole('button', { name: 'Utwórz token' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Nazwa'), { target: { value: ' Laptop ' } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/me/tokens', { name: 'Laptop' }));
    expect(await screen.findByDisplayValue('hive_secret')).toBeTruthy();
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

describe('language picker (PLQ-478)', () => {
  afterEach(() => {
    session.settings = {};
    setLocalePreference('pl');
  });

  it('saves the choice in the user settings and shows English copy for English', () => {
    nav.search = { tab: 'appearance' };
    renderPage();
    const group = screen.getByRole('radiogroup', { name: 'Język' });
    expect(group.querySelector('[aria-checked="true"]')?.textContent).toBe('English'); // absent = English
    fireEvent.click(within(group).getByRole('radio', { name: 'Polski' }));
    expect(session.updateSettings).toHaveBeenCalledWith({ locale: 'pl' });
    fireEvent.click(within(group).getByRole('radio', { name: 'Systemowy' }));
    expect(session.updateSettings).toHaveBeenCalledWith({ locale: 'system' });
    cleanup();

    setLocalePreference('en');
    session.settings = { locale: 'en' };
    renderPage();
    const en = screen.getByRole('radiogroup', { name: 'Language' });
    expect(en.querySelector('[aria-checked="true"]')?.textContent).toBe('English');
    expect(within(en).getByRole('radio', { name: 'System' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeTruthy();
    expect(screen.getByText('Settings')).toBeTruthy();
  });
});

describe('Settings → Modules tab (PLQ-639, D86)', () => {
  const ids = (role: 'admin' | 'member', opts: Parameters<typeof settingsPanelDefs>[1]) => settingsPanelDefs((r) => r === 'member' || role === 'admin', opts).map((p) => p.id);

  it('is shown only to admins and owners on a server with the capability org-modules', () => {
    expect(ids('admin', { modules: true })).toContain('modules');
    expect(ids('member', { modules: true })).not.toContain('modules');
    expect(ids('admin', { modules: false })).not.toContain('modules');
    expect(ids('admin', {})).not.toContain('modules');
  });
});
