import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AnchorHTMLAttributes } from 'react';
import type { IntegrationSummary } from './types';

const navigate = vi.fn();
let data: IntegrationSummary[] = [];
const mutation = { mutate: vi.fn(), isPending: false, data: undefined };
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ to, search, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; search?: Record<string, string> }) => (
    <a href={search ? `${to}?${new URLSearchParams(search).toString()}` : to} {...rest} />
  ),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ hasRole: () => true, projects: [] }),
  // the marketplace fills `catalog.icon`; the panel must render logos through it (no cross-module import)
  slotEntries: (name: string) =>
    name === 'catalog.icon'
      ? [{ id: 'icon', order: 0, moduleId: 'marketplace', component: ({ kind, slug }: { kind: string; slug: string }) => <span data-testid="catalog-icon">{`${kind}:${slug}`}</span> }]
      : [],
}));
vi.mock('./api', () => ({
  useIntegrations: () => ({ isLoading: false, isError: false, data }),
  useSaveIntegration: () => mutation,
  useTestIntegration: () => mutation,
  useRemoveIntegration: () => mutation,
  useSetPolling: () => mutation,
  usePollIntegrationNow: () => mutation,
}));
const { IntegrationsPanel } = await import('./IntegrationsPanel');

afterEach(() => {
  cleanup();
  navigate.mockClear();
});

const summary = (over: Partial<IntegrationSummary>): IntegrationSummary => ({
  slug: 'github',
  name: 'GitHub',
  description: '',
  version: '1.1.0',
  icon: null,
  available: true,
  configured: true,
  enabled: true,
  settings: {},
  secrets: {},
  fields: [],
  webhookUrl: '',
  webhookEvents: [],
  tools: [],
  actions: [],
  updatedAt: null,
  delivery: {
    mode: 'none',
    webhook: { configured: false, lastAt: null, lastEvent: null, count: 0 },
    polling: { supported: false, enabled: false, intervalSeconds: 300, defaultIntervalSeconds: 300, pollers: [] },
  },
  ...over,
});

describe('Settings → Integrations', () => {
  it('points to the Marketplace apps category when nothing is installed', () => {
    data = [];
    render(<IntegrationsPanel />);
    screen.getByText('Brak zainstalowanych integracji');
    fireEvent.click(screen.getByRole('button', { name: /Przeglądaj integracje w Marketplace/ }));
    expect(navigate).toHaveBeenCalledWith({ to: '/marketplace', search: { tab: 'app' } });
  });

  it('lists installed integrations with a link to more, unavailable ones last and explained', () => {
    data = [summary({ slug: 'jira', name: 'Jira', available: false, configured: false }), summary({ slug: 'sentry', name: 'Sentry', enabled: false })];
    render(<IntegrationsPanel />);
    expect(screen.getByRole('link', { name: /Więcej integracji w Marketplace/ }).getAttribute('href')).toBe('/marketplace?tab=app');
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Sentry', 'Jira']);
    screen.getByText('Wyłączona');
    screen.getByText('Niedostępna');
    screen.getByText(/plugin nie jest dostępny na tym serwerze/);
    expect(screen.getByRole('link', { name: 'Marketplace' }).getAttribute('href')).toBe('/marketplace/item/app/jira');
    // the unavailable card has no form to save, only the way out
    expect(screen.getAllByRole('button', { name: 'Zapisz' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Odłącz' })).toHaveLength(2);
    expect(screen.getAllByTestId('catalog-icon').map((e) => e.textContent)).toEqual(['app:sentry', 'app:jira']);
  });
});
