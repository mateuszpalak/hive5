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
    settingsPanels: [
      { id: 'integrations', label: 'Integracje', hint: 'GitHub i webhooki', group: 'connections', scope: 'org', icon: Bell, order: 10, component: () => <p>Panel integracji</p> },
      { id: 'agents-autonomy', label: 'Autonomia i hamulec', hint: 'Co agenty mogą robić same', group: 'safety', scope: 'org', icon: Bell, order: 15, component: () => <p>Panel autonomii</p> },
    ],
    moduleProviders: [],
    moduleBackgrounds: [],
  };
});

import { SettingsPage } from './SettingsPage';
import { settingsPanelInfos } from './settings/panels';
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
    fireEvent.click(screen.getByRole('tab', { name: 'Połączenia' }));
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
    expect(within(groups!).getByRole('tab', { name: 'Połączenia' }).getAttribute('aria-selected')).toBe('false');
    expect(within(panels!).getByRole('tab', { name: 'Powiadomienia' }).getAttribute('aria-selected')).toBe('true');
    expect(within(panels!).getByRole('tab', { name: 'Wygląd' }).getAttribute('aria-selected')).toBe('false');
    expect(within(panels!).queryByRole('tab', { name: 'Integracje' })).toBeNull();
  });

  it('shows the role as a neutral chip in the „Twój profil” header (PLQ-468)', () => {
    session.role = 'owner';
    renderPage();
    const chip = screen.getByText(/Właściciel · Acme/);
    expect(chip.getAttribute('data-tone')).toBe('neutral');
    expect(chip.querySelector('svg')).toBeTruthy();
    const section = screen.getByRole('heading', { name: 'Twój profil' }).closest('section')!;
    expect(section.contains(chip)).toBe(true);
    expect(section.querySelector('form')?.className).toContain('bg-fill');
    expect(screen.getAllByText(/Właściciel · Acme/)).toHaveLength(1);
    expect(screen.getByText('ja@acme.example')).toBeTruthy();
  });

  it('keeps the theme picker only in Appearance; the overview shows the choice and links there', () => {
    const { rerender } = renderPage();
    expect(screen.queryByRole('radiogroup', { name: 'Motyw' })).toBeNull();
    const link = screen.getAllByRole('button').find((el) => !el.closest('nav') && el.textContent?.includes('Wygląd'))!;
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
  it('shows an empty list and the create action in the page header; the token is created in a dialog form', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ token: 'hive_secret' });
    nav.search = { tab: 'tokens' };
    renderPage();
    const empty = await screen.findByText('Nie ma jeszcze tokenów');
    expect(empty.closest('[data-list-empty]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Utwórz token' }).closest('[data-settings-header-actions]')).toBeTruthy();
    expect(screen.queryByPlaceholderText('Nazwa, np. Laptop, Claude Code')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz token' }));
    const dialog = screen.getByRole('dialog', { name: 'Utwórz token API' });
    const submit = within(dialog).getByRole('button', { name: 'Utwórz token' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Nazwa'), { target: { value: ' Laptop ' } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/me/tokens', { name: 'Laptop' }, expect.anything()));
    expect(await screen.findByDisplayValue('hive_secret')).toBeTruthy();
  });
});

describe('changing the password (D161)', () => {
  it('is hidden without a password and otherwise sends both passwords, with the length checked first', async () => {
    renderPage();
    expect(screen.queryByRole('button', { name: /^Zmień hasło/ })).toBeNull();
    cleanup();
    vi.mocked(api.get).mockImplementation((async (url: string) => (url === '/api/me/password' ? { changeable: true } : { features: [], tokens: [], members: [], projects: [] })) as never);
    vi.mocked(api.post).mockReset().mockResolvedValueOnce({ revokedSessions: 1 });
    nav.search = {};
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /^Zmień hasło/ }));
    const dialog = screen.getByRole('dialog', { name: 'Zmień hasło' });
    const submit = within(dialog).getByRole('button', { name: 'Zmień hasło' });
    fireEvent.change(within(dialog).getByLabelText('Obecne hasło'), { target: { value: 'stare hasło 123' } });
    fireEvent.change(within(dialog).getByLabelText('Nowe hasło'), { target: { value: 'krótkie' } });
    fireEvent.click(submit);
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Nowe hasło'), { target: { value: 'nowe długie hasło' } });
    fireEvent.click(submit);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/me/password', { currentPassword: 'stare hasło 123', newPassword: 'nowe długie hasło' }, expect.anything()));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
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
    expect(group.querySelector('[aria-checked="true"]')?.textContent).toBe('English');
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
    expect(screen.getByRole('heading', { level: 1, name: 'Appearance' })).toBeTruthy();
  });
});

describe('settings groups and scope (PLQ-682)', () => {
  it('lists every section on the overview, grouped, with its hint', () => {
    renderPage();
    for (const title of ['Twoje konto', 'Bezpieczeństwo', 'Zespół', 'Połączenia', 'Aplikacja']) expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    const row = screen.getAllByRole('button').find((el) => !el.closest('nav') && el.textContent?.includes('Autonomia i hamulec'))!;
    expect(row.closest('li')!.textContent).toContain('Co agenty mogą robić same');
    expect(screen.getAllByRole('button').some((el) => !el.closest('nav') && el.textContent?.includes('Tokeny API'))).toBe(true);
  });

  it('shows whom a panel changes as a chip', () => {
    nav.search = { tab: 'appearance' };
    renderPage();
    expect(screen.getByText('Tylko Ty').closest('[data-settings-scope]')?.getAttribute('data-settings-scope')).toBe('personal');
    cleanup();
    nav.search = { tab: 'integrations' };
    renderPage();
    expect(screen.getByText('Cała organizacja')).toBeTruthy();
  });

  it('titles the page with the panel, its hint and scope, and boxes its sections (D113)', () => {
    nav.search = { tab: 'tokens' };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Tokeny API' })).toBeTruthy();
    expect(screen.getByText('Dostęp dla Claude Code i własnych skryptów')).toBeTruthy();
    const section = screen.getByRole('heading', { level: 2, name: 'Tokeny API' }).closest('section');
    expect(section?.getAttribute('data-list-section')).toBe('boxed');
  });

  it('opens the merged autonomy tab from the old chain brake link', () => {
    nav.search = { tab: 'agents-chain-brake' };
    renderPage();
    expect(screen.getByText('Panel autonomii')).toBeTruthy();
  });

  it('sorts the panels by group, then by order', () => {
    const ids = settingsPanelInfos(() => true).map((p) => p.id);
    expect(ids).toEqual(['profile', 'appearance', 'notifications', 'tokens', 'agents-autonomy', 'org', 'projects', 'modules', 'integrations', 'app', 'experimental']);
  });
});

describe('Settings → Modules tab (PLQ-639, D86)', () => {
  const ids = (role: 'admin' | 'member') => settingsPanelInfos((r) => r === 'member' || role === 'admin').map((p) => p.id);

  it('is shown only to admins and owners', () => {
    expect(ids('admin')).toContain('modules');
    expect(ids('member')).not.toContain('modules');
  });
});
