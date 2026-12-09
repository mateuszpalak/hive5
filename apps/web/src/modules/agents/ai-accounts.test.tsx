import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProviderAccountStatus, ProviderInfo, ProviderLimits } from '@hive/contracts';

const base: ProviderInfo = {
  id: 'claude',
  name: 'Claude',
  description: 'Provider Claude',
  version: '1.4.0',
  latestVersion: '1.4.0',
  versions: ['1.4.0'],
  updateAvailable: false,
  available: true,
  status: 'stable',
  login: 'cli_code',
  models: [],
  changelog: [],
  installed: true,
  icon: 'sparkles',
};
let providers: ProviderInfo[] = [];
let statuses: Record<string, ProviderAccountStatus> = {};
let limits: ProviderLimits | null = null;
/** PLQ-620: `?deviceId=` reads the account of that device */
let limitsByDevice: Record<string, ProviderLimits> = {};
let serverLogins: { provider: string; members: number }[] = [];

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, hasRole: () => true }),
  platform: { openExternal: async () => {} },
  // the marketplace fills `catalog.icon`; the panel must render through it
  slotEntries: (name: string) =>
    name === 'catalog.icon'
      ? [{ id: 'icon', order: 0, moduleId: 'marketplace', component: ({ slug, icon }: { slug: string; icon: string | null }) => <span data-testid="catalog-icon">{`${slug}:${icon}`}</span> }]
      : [],
  api: {
    get: async (url: string, opts?: { query?: { deviceId?: string } }) => {
      if (url === '/api/agents/providers') return { providers };
      const status = /\/providers\/([^/]+)\/status$/.exec(url)?.[1];
      if (status) return { status: statuses[status] ?? { provider: status, connected: false, checkedAt: '' } };
      const byDevice = opts?.query?.deviceId ? limitsByDevice[opts.query.deviceId] : undefined;
      if (url.endsWith('/limits')) return { limits: byDevice ?? limits ?? { provider: 'claude', windows: [], fetchedAt: '' } };
      if (url === '/api/agents/providers/server-logins') return { serverLogins };
      return {};
    },
    post: async () => ({}),
    delete: async () => ({ removed: true }),
  },
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, search, className }: { children: ReactNode; search?: { tab?: string }; className?: string }) => (
    <a href={`/marketplace?tab=${search?.tab ?? ''}`} className={className}>
      {children}
    </a>
  ),
  useNavigate: () => () => {},
}));

const { AiAccountsPanel } = await import('./AiAccountsPanel');

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AiAccountsPanel />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  statuses = {};
  limits = null;
  limitsByDevice = {};
  serverLogins = [];
});

describe('Settings → Konta AI', () => {
  it('lists only installed providers, with the marketplace logo and a link to more', async () => {
    providers = [
      base,
      { ...base, id: 'codex', name: 'Codex', available: false, status: 'coming_soon', installed: false, icon: '🧩' },
      { ...base, id: 'gemini', name: 'Gemini', installed: false, icon: null },
    ];
    renderPanel();
    expect(await screen.findByRole('heading', { name: 'Claude' })).toBeTruthy();
    expect(screen.queryByText('Codex')).toBeNull();
    expect(screen.queryByText('Gemini')).toBeNull();
    expect(screen.getAllByTestId('catalog-icon').map((e) => e.textContent)).toEqual(['claude:sparkles']);
    expect(screen.getByRole('link', { name: /Więcej dostawców w Marketplace/ }).getAttribute('href')).toBe('/marketplace?tab=provider');
  });

  it('keeps a connected account of an uninstalled provider manageable', async () => {
    providers = [{ ...base, installed: false }];
    statuses = {
      claude: { provider: 'claude', connected: true, account: { email: 'ala@smoke.test' }, checkedAt: '', source: 'server', devices: [], serverLogin: { stored: true, allowed: true } },
    };
    renderPanel();
    expect(await screen.findByRole('heading', { name: 'Claude' })).toBeTruthy();
    expect(screen.getByText('Niezainstalowany')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Usuń login z serwera/ })).toBeTruthy();
    expect(screen.getByText(/nie jest zainstalowany w organizacji/)).toBeTruthy();
  });

  // PLQ-576 (D60): the server keeps no login; the person's devices answer
  it('without a device: no server sign-in, "Add device" instead', async () => {
    providers = [base];
    statuses = { claude: { provider: 'claude', connected: false, checkedAt: '', source: 'devices', devices: [], serverLogin: { stored: false, allowed: false } } };
    renderPanel();
    expect(await screen.findByRole('button', { name: /Dodaj urządzenie/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Połącz konto/ })).toBeNull();
    expect(screen.queryByTestId('server-login-notice')).toBeNull();
  });

  it('lists the devices with their login and says where the limits come from', async () => {
    providers = [base];
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    statuses = {
      claude: {
        provider: 'claude',
        connected: true,
        account: { email: 'ala@smoke.test', plan: 'max' },
        checkedAt: '',
        source: 'devices',
        devices: [
          { deviceId: 'd1', name: 'Ala MacBook', online: true, loggedIn: true, account: { email: 'ala@smoke.test', plan: 'max' }, checkedAt: at },
          { deviceId: 'd2', name: 'Stary laptop', online: false, loggedIn: null, checkedAt: null },
        ],
        serverLogin: { stored: false, allowed: false },
      },
    };
    limits = {
      provider: 'claude',
      windows: [{ id: 'five_hour', label: 'Sesja (5 godzin)', usedPercent: 40, resetsAt: null }],
      fetchedAt: at,
      stale: false,
      origin: { kind: 'device', deviceId: 'd1', deviceName: 'Ala MacBook' },
    };
    renderPanel();
    const list = await screen.findByTestId('device-logins');
    // D69: the devices are a grouped list, one row each
    expect(list.hasAttribute('data-list-group')).toBe(true);
    expect(list.querySelectorAll('[data-list-row]')).toHaveLength(2);
    expect(list.textContent).toContain('Ala MacBook');
    expect(list.textContent).toContain('Zalogowane');
    expect(list.textContent).toContain('Brak zgłoszenia');
    expect(await screen.findByText(/Z Twojego urządzenia Ala MacBook, 5 min temu/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Połącz konto/ })).toBeNull();
  });

  it('PLQ-620 (D85): devices on different Claude accounts: the header counts them, limits per account', async () => {
    providers = [base];
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    const login = (deviceId: string, name: string, email: string) => ({ deviceId, name, online: true, loggedIn: true, account: { email }, checkedAt: at });
    statuses = {
      claude: {
        provider: 'claude',
        connected: true,
        account: { email: 'ala@work.example' },
        checkedAt: '',
        source: 'devices',
        devices: [login('d1', 'Praca', 'ala@work.example'), login('d2', 'Dom', 'ala@home.example'), login('d3', 'Tablet', 'Ala@Work.example')],
        serverLogin: { stored: false, allowed: false },
      },
    };
    const reading = (usedPercent: number, deviceId: string, deviceName: string): ProviderLimits => ({
      provider: 'claude',
      windows: [{ id: 'five_hour', label: 'Sesja (5 godzin)', usedPercent, resetsAt: null }],
      fetchedAt: at,
      stale: false,
      origin: { kind: 'device', deviceId, deviceName },
    });
    limitsByDevice = { d1: reading(97, 'd1', 'Praca'), d2: reading(12, 'd2', 'Dom') };
    renderPanel();
    // not the first device's address alone: both accounts, counted with the Polish plural
    expect(await screen.findByText(/2 konta Claude: ala@work\.example, ala@home\.example/)).toBeTruthy();
    expect(screen.getByText(/Twoje urządzenia używają różnych kont/)).toBeTruthy();
    expect(screen.getByText('Limity ala@work.example')).toBeTruthy();
    expect(screen.getByText('Używane na: Praca, Tablet')).toBeTruthy();
    expect(screen.getByText('Limity ala@home.example')).toBeTruthy();
    expect(await screen.findByText(/Z Twojego urządzenia Praca/)).toBeTruthy();
    expect(await screen.findByText(/Z Twojego urządzenia Dom/)).toBeTruthy();
  });

  it('marks a stored server login as deprecated with "Remove server login"', async () => {
    providers = [base];
    statuses = {
      claude: { provider: 'claude', connected: false, checkedAt: '', source: 'devices', devices: [], serverLogin: { stored: true, allowed: false } },
    };
    renderPanel();
    const notice = await screen.findByTestId('server-login-notice');
    expect(notice.textContent).toContain('Przestarzałe');
    expect(notice.textContent).toContain('Hive5 nie usuwa ich samo');
    expect(screen.getByRole('button', { name: /Usuń login z serwera/ })).toBeTruthy();
  });

  it('shows admins how many members still keep a server login', async () => {
    providers = [base];
    serverLogins = [{ provider: 'claude', members: 3 }];
    renderPanel();
    const card = await screen.findByTestId('members-server-logins');
    expect(card.textContent).toContain('3 członków nadal ma login zapisany na serwerze.');
    expect(screen.getByRole('button', { name: /Usuń wszystkie loginy z serwera/ })).toBeTruthy();
  });

  it('shows an empty state pointing to the marketplace when nothing is installed', async () => {
    providers = [{ ...base, installed: false }];
    renderPanel();
    expect(await screen.findByText('Brak zainstalowanych dostawców AI')).toBeTruthy();
    expect(document.querySelector('[data-list-empty]')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Więcej dostawców w Marketplace/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Claude' })).toBeNull();
  });
});
