import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProviderAccountStatus, ProviderInfo } from '@hive/contracts';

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
    get: async (url: string) => {
      if (url === '/api/agents/providers') return { providers };
      const status = /\/providers\/([^/]+)\/status$/.exec(url)?.[1];
      if (status) return { status: statuses[status] ?? { provider: status, connected: false, checkedAt: '' } };
      if (url.endsWith('/limits')) return { limits: { provider: 'claude', windows: [], fetchedAt: '' } };
      return {};
    },
    post: async () => ({}),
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
    statuses = { claude: { provider: 'claude', connected: true, account: { email: 'ala@smoke.test' }, checkedAt: '' } };
    renderPanel();
    expect(await screen.findByRole('heading', { name: 'Claude' })).toBeTruthy();
    expect(screen.getByText('Niezainstalowany')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Wyloguj/ })).toBeTruthy();
    expect(screen.getByText(/nie jest zainstalowany w organizacji/)).toBeTruthy();
  });

  it('shows an empty state pointing to the marketplace when nothing is installed', async () => {
    providers = [{ ...base, installed: false }];
    renderPanel();
    expect(await screen.findByText('Brak zainstalowanych dostawców AI')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Więcej dostawców w Marketplace/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Claude' })).toBeNull();
  });
});
