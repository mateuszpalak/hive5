import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AnchorHTMLAttributes } from 'react';
import type { IntegrationSummary } from './types';

const navigate = vi.fn();
let data: IntegrationSummary[] = [];
let repos: { projectId: string; name: string; primary: boolean; sentryProject: string | null; githubRepo: string | null }[] = [];
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const projects = [
  { id: P1, name: 'Shop', createdAt: '2026-01-01T00:00:00.000Z', settings: { sentryProject: 'shop' } },
  { id: P2, name: 'Admin', createdAt: '2026-02-01T00:00:00.000Z', settings: {} },
];
const mutation = { mutate: vi.fn(), isPending: false, data: undefined };
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ to, search, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; search?: Record<string, string> }) => (
    <a href={search ? `${to}?${new URLSearchParams(search).toString()}` : to} {...rest} />
  ),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ hasRole: () => true, projects }),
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
  useOrgRepos: () => ({ isLoading: false, data: repos }),
  useSetPolling: () => mutation,
  usePollIntegrationNow: () => mutation,
}));
const { IntegrationsPanel } = await import('./IntegrationsPanel');

afterEach(() => {
  cleanup();
  navigate.mockClear();
  mutation.mutate.mockClear();
  repos = [];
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
    // PLQ-599 (d1): "remove" here turns the app off, it does not uninstall it
    expect(screen.getAllByRole('button', { name: 'Wyłącz' })).toHaveLength(2);
    expect(screen.getAllByTestId('catalog-icon').map((e) => e.textContent)).toEqual(['app:sentry', 'app:jira']);
  });

  it('PLQ-599: shows the Sentry mapping read-only with a link to Projects; older rows can only be removed', () => {
    repos = [{ projectId: P2, name: 'panel', primary: true, sentryProject: 'admin-panel', githubRepo: null }];
    data = [summary({ slug: 'sentry', name: 'Sentry', settings: { projects: [{ projectId: P2, sentryProject: 'shop' }] } })];
    render(<IntegrationsPanel />);
    screen.getByText('Projekty Sentry');
    // no editing: no project picker, no slug input, no "add"
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Dodaj powiązanie/ })).toBeNull();
    screen.getByText('Starsze powiązanie');
    screen.getByText('admin-panel');
    screen.getByText(/repozytorium panel/);
    screen.getByText(/cały projekt/);
    // the project-level "shop" loses to the older row for "shop"
    screen.getByText('Nieużywane');
    expect(screen.getByRole('link', { name: /Ustawienia projektów/ }).getAttribute('href')).toBe('/settings?tab=projects');
    fireEvent.click(screen.getByRole('button', { name: 'Usuń starsze powiązanie shop' }));
    expect(mutation.mutate).toHaveBeenCalledWith({ slug: 'sentry', settings: { projects: [] } }, expect.anything());
  });
});
