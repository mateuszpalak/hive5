import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DashboardData, ProviderLimits } from '@hive/contracts';

const h = vi.hoisted(() => ({ navigate: vi.fn(), dashboard: null as unknown }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => h.navigate,
}));
vi.mock('./session', () => ({
  useSession: () => ({ user: { id: 'me', name: 'Ala Smoke', email: 'ala@smoke.test', avatarUrl: null }, org: { id: 'org-1' }, settings: {}, updateSettings: vi.fn() }),
}));
vi.mock('./TopNav', async () => {
  const { LifeBuoy, Settings, Store } = await import('lucide-react');
  return {
    railNavItems: () => [],
    railFooterNavItems: () => [
      { to: '/marketplace', label: 'Marketplace', icon: Store, order: 900, rail: 'footer' },
      { to: '/support', label: 'Support', icon: LifeBuoy, order: 1010, rail: 'footer' },
      { to: '/settings', label: 'Ustawienia', icon: Settings, order: 1020, rail: 'footer' },
    ],
  };
});
vi.mock('@/lib/hooks', () => ({ usePresence: () => 'online', useWsStatus: () => 'open', useWsEvent: () => {} }));
vi.mock('@/lib/ws', () => ({ ws: { on: () => () => {}, stop: vi.fn() } }));
vi.mock('@/lib/auth', () => ({ logout: vi.fn(async () => {}) }));
vi.mock('@/lib/theme', () => ({ useTheme: () => ['system', vi.fn()] }));
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(async () => h.dashboard) } }));

import { Rail } from './Rail';

const limits = (five: number, week: number): ProviderLimits => ({
  provider: 'claude',
  fetchedAt: '2026-11-29T09:59:00Z',
  stale: false,
  windows: [
    { id: 'five_hour', label: 'Sesja 5 h', usedPercent: five, resetsAt: null },
    { id: 'seven_day', label: 'Tydzień', usedPercent: week, resetsAt: null },
  ],
});

function renderRail() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Rail active={null} />
    </QueryClientProvider>,
  );
}

describe('<Rail> footer (PLQ-447)', () => {
  beforeEach(() => {
    h.navigate.mockClear();
    h.dashboard = { limits: limits(47, 7) } as unknown as DashboardData;
  });
  afterEach(cleanup);

  it('has no limit rings; the footer is Marketplace, Support, Ustawienia, then the user menu', () => {
    renderRail();
    expect(screen.queryByRole('button', { name: /Limity Claude/ })).toBeNull();
    const settings = screen.getByRole('link', { name: 'Ustawienia' });
    const marketplace = screen.getByRole('link', { name: 'Marketplace' });
    const support = screen.getByRole('link', { name: 'Support' });
    const avatar = screen.getByRole('button', { name: 'Konto: Ala Smoke' });
    expect(support.getAttribute('href')).toBe('/support');
    expect(marketplace.compareDocumentPosition(support) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(support.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(settings.compareDocumentPosition(avatar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the user menu opens with my profile: the name/email header leads to /people/:id (PLQ-467)', () => {
    renderRail();
    fireEvent.click(screen.getByRole('button', { name: 'Konto: Ala Smoke' }));
    const items = screen.getAllByRole('menuitem');
    expect(items[0]?.textContent).toContain('Ala Smoke');
    expect(items[0]?.textContent).toContain('ala@smoke.test');
    expect(items[0]?.textContent).toContain('Mój profil');
    fireEvent.click(items[0]!);
    expect(h.navigate).toHaveBeenCalledWith({ to: '/people/$userId', params: { userId: 'me' } });
  });

  it('the user menu has no Ustawienia item but keeps the Claude limits (→ Konta AI)', async () => {
    renderRail();
    fireEvent.click(screen.getByRole('button', { name: 'Konto: Ala Smoke' }));
    expect(screen.queryByRole('menuitem', { name: /^Ustawienia/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Konto: Ala Smoke' }));

    fireEvent.click(screen.getByRole('button', { name: 'Konto: Ala Smoke' }));
    const item = await screen.findByRole('menuitem', { name: /Limity Claude.*5 h 53% · Tydzień 93%/ });
    fireEvent.click(item);
    expect(h.navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'ai-accounts' } });
  });
});
