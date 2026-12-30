import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SettingsPageAction } from './settings/header-actions';
import type { WebModule } from '@/module-api';

const nav = vi.hoisted(() => ({ search: {} as Record<string, unknown> }));
const session = vi.hoisted(() => ({ updateSettings: vi.fn(async () => {}), settings: {} as Record<string, unknown>, role: 'member' }));

const values = vi.hoisted(() => ({
  autonomy: (): string | null => 'pytaj · domyślnie',
  rules: (): string | null => null,
  stopRulesBroken: false,
}));

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/settings', search: nav.search, href: `/settings?${JSON.stringify(nav.search)}`, state: {} } }),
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
    hasRole: (r: string) => r === 'member' || session.role === 'owner' || r === session.role,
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
    settingsSections: [
      {
        id: 'agents-autonomy',
        panel: 'agent-safety',
        label: 'Autonomia i hamulec',
        hint: 'Co agenty mogą robić same',
        scope: 'org',
        minRole: 'admin',
        order: 15,
        component: () => <p>Panel autonomii</p>,
        useValue: () => values.autonomy(),
      },
      {
        id: 'agents-permission-rules',
        panel: 'agent-safety',
        label: 'Reguły zgód',
        hint: 'Na co agenty mają stałą zgodę',
        scope: 'mixed',
        order: 20,
        component: () => (
          <>
            <SettingsPageAction>
              <button type="button">Dodaj zgodę</button>
            </SettingsPageAction>
            <p>Panel zgód</p>
          </>
        ),
        useValue: () => values.rules(),
      },
      {
        id: 'agents-stop-rules',
        panel: 'agent-safety',
        label: 'Reguły zatrzymania',
        hint: 'O co agenty zawsze pytają',
        scope: 'org',
        order: 25,
        component: () => {
          if (values.stopRulesBroken) throw new Error('boom');
          return <p>Panel zatrzymań</p>;
        },
      },
      {
        id: 'automations-integrations',
        panel: 'integrations',
        label: 'Integracje',
        hint: 'GitHub i webhooki',
        scope: 'org',
        order: 30,
        component: () => <p>Lista integracji</p>,
        subview: { param: 'integration', component: ({ id }: { id: string }) => <p>Formularz {id}</p> },
      },
      { id: 'a2a', panel: 'integrations', label: 'Agenty A2A', hint: 'Agenty z innych serwerów', scope: 'org', order: 35, component: () => <p>Panel A2A</p> },
    ],
    moduleProviders: [],
    moduleBackgrounds: [],
  };
});

import { SettingsPage } from './SettingsPage';
import { collectSettingsCards } from './settings-cards';
import { setLocalePreference } from '@/lib/i18n';
import { api } from '@/lib/api';

afterEach(() => {
  cleanup();
  nav.search = {};
  session.role = 'member';
  session.updateSettings.mockClear();
  values.autonomy = () => 'pytaj · domyślnie';
  values.rules = () => null;
  values.stopRulesBroken = false;
});

const pageTree = () => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <SettingsPage />
  </QueryClientProvider>
);
const section = (id: string) => document.querySelector(`[data-settings-section="${id}"]`);
const row = (title: string) => screen.getAllByRole('link').find((el) => el.textContent?.includes(title))!;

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

  it('shows the role as a neutral chip in the „Twój profil” header (PLQ-468)', () => {
    session.role = 'owner';
    nav.search = { tab: 'profile' };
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
    expect(row('Wygląd').closest('li')!.textContent).toContain('Systemowy, English');
    fireEvent.click(row('Wygląd'));
    expect(nav.search).toEqual({ tab: 'appearance' });
    rerender(pageTree());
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
    nav.search = { tab: 'profile' };
    renderPage();
    expect(screen.queryByRole('button', { name: /^Zmień hasło/ })).toBeNull();
    cleanup();
    vi.mocked(api.get).mockImplementation((async (url: string) => (url === '/api/me/password' ? { changeable: true } : { features: [], tokens: [], members: [], projects: [] })) as never);
    vi.mocked(api.post).mockReset().mockResolvedValueOnce({ revokedSessions: 1 });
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

describe('settings overview (PLQ-948)', () => {
  it('is what Settings opens with: every panel by group with its value now, and the setup at the end', () => {
    session.role = 'admin';
    renderPage();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Twoje konto', 'Agenty', 'Zespół', 'Połączenia', 'Aplikacja', 'Konfiguracja']);
    expect(row('Autonomia i zgody').closest('li')!.textContent).toContain('Autonomia i hamulec: pytaj · domyślnie');
    expect(row('Integracje').closest('li')!.textContent).toContain('GitHub, Sentry, agenty na innych serwerach');
    expect(screen.queryByRole('heading', { name: 'Twój profil' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Uruchom konfigurację ponownie/ }));
    expect(session.updateSettings).toHaveBeenCalledTimes(1);
  });

  it('shows nothing while a value is unknown or broken, never a spinner or a guess', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    session.role = 'admin';
    values.autonomy = () => {
      throw new Error('boom');
    };
    renderPage();
    const shown = document.querySelector('[data-settings-values="agent-safety"]')!;
    expect(shown.textContent).toBe('');
    expect(shown.className).toContain('min-h-4');
    expect(screen.queryByRole('status')).toBeNull();
    expect(row('Autonomia i zgody')).toBeTruthy();
  });

  it('an unknown tab opens the overview', () => {
    nav.search = { tab: 'nope' };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Ustawienia' })).toBeTruthy();
  });

  it('a panel has a way back to the overview for phones, which have no list of panels next to it', () => {
    nav.search = { tab: 'appearance' };
    renderPage();
    const back = screen.getByRole('link', { name: 'Wszystkie ustawienia' });
    expect(back.className).toContain('md:hidden');
    expect(back.className).toContain('pointer-coarse:min-h-touch');
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});

describe('a panel made of sections (PLQ-948)', () => {
  const scrolled = vi.fn();
  beforeEach(() => {
    scrolled.mockReset();
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled(this.getAttribute('data-settings-section'));
    };
    session.role = 'admin';
  });

  it('opens the first section and folds the rest, which show their value', () => {
    values.rules = () => '2 reguły';
    nav.search = { tab: 'agent-safety' };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Autonomia i zgody' })).toBeTruthy();
    expect(screen.getByText('Panel autonomii')).toBeTruthy();
    expect(screen.queryByText('Panel zgód')).toBeNull();
    expect(section('agents-permission-rules')!.textContent).toContain('2 reguły');
    expect(scrolled).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Reguły zgód/ }));
    expect(screen.getByText('Panel zgód')).toBeTruthy();
    expect(screen.getByText('Panel autonomii')).toBeTruthy();
    expect(
      within(section('agents-permission-rules') as HTMLElement)
        .getByRole('button', { name: 'Dodaj zgodę' })
        .closest('[data-settings-header-actions]'),
    ).toBeTruthy();
  });

  it('a link to a section opens and scrolls to it, also when the panel is already open', () => {
    nav.search = { tab: 'agents-stop-rules' };
    const { rerender } = renderPage();
    expect(screen.getByText('Panel zatrzymań')).toBeTruthy();
    expect(screen.queryByText('Panel autonomii')).toBeNull();
    expect(scrolled).toHaveBeenLastCalledWith('agents-stop-rules');
    nav.search = { tab: 'agents-permission-rules' };
    rerender(pageTree());
    expect(screen.getByText('Panel zgód')).toBeTruthy();
    expect(scrolled).toHaveBeenLastCalledWith('agents-permission-rules');
  });

  it('opens the autonomy section from the old chain brake link', () => {
    nav.search = { tab: 'agents-chain-brake' };
    renderPage();
    expect(section('agents-autonomy')!.getAttribute('data-open')).toBe('true');
    expect(screen.getByText('Panel autonomii')).toBeTruthy();
  });

  it('a member gets the rules without the autonomy section, and its link opens the same panel', () => {
    session.role = 'member';
    nav.search = { tab: 'agents-autonomy' };
    renderPage();
    expect(section('agents-autonomy')).toBeNull();
    expect(section('agents-stop-rules')).toBeTruthy();
    expect(screen.getByText('Panel zgód')).toBeTruthy();
  });

  it('says whom it changes per section when they differ, and once when they do not', () => {
    const scopes = () => [...document.querySelectorAll('[data-settings-scope]')].map((el) => el.getAttribute('data-settings-scope'));
    nav.search = { tab: 'agent-safety' };
    renderPage();
    expect(scopes()).toEqual(['org', 'mixed', 'org']);
    cleanup();
    nav.search = { tab: 'integrations' };
    renderPage();
    expect(scopes()).toEqual(['org']);
    cleanup();
    nav.search = { tab: 'appearance' };
    renderPage();
    expect(scopes()).toEqual(['personal']);
  });

  it('a broken section does not take the others with it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    values.stopRulesBroken = true;
    nav.search = { tab: 'agents-stop-rules' };
    renderPage();
    expect(screen.getByText('Nie udało się wyświetlić tej sekcji ustawień.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Reguły zgód/ }));
    expect(screen.getByText('Panel zgód')).toBeTruthy();
  });

  it('opens a view of its own inside a section from the address, with a way back to the section', () => {
    nav.search = { tab: 'automations-integrations', integration: 'github' };
    renderPage();
    expect(screen.getByText('Formularz github')).toBeTruthy();
    expect(screen.queryByText('Lista integracji')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Integracje' }));
    expect(nav.search).toEqual({ tab: 'automations-integrations' });
  });

  it('says the name of a panel once, and boxes its content (D113, D220)', () => {
    nav.search = { tab: 'tokens' };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Tokeny API' })).toBeTruthy();
    expect(screen.getByText('Dostęp dla Claude Code i własnych skryptów')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Tokeny API' })).toBeNull();
    expect(
      screen
        .getByText(/^Osobiste tokeny/)
        .closest('section')
        ?.getAttribute('data-list-section'),
    ).toBe('boxed');
  });
});
