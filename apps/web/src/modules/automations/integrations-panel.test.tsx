import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
let modulesOff = new Set<string>();
let testResult: { ok: boolean; message: string } | undefined;
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ to, search, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; search?: Record<string, string> }) => (
    <a href={search ? `${to}?${new URLSearchParams(search).toString()}` : to} {...rest} />
  ),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/app/settings/header-actions')),
  ...(await vi.importActual<object>('@/app/settings/SettingsHeading')),
  useSession: () => ({ hasRole: () => true, projects }),
  useModulesOff: () => modulesOff,
  slotEntries: (name: string) =>
    name === 'catalog.icon'
      ? [{ id: 'icon', order: 0, moduleId: 'marketplace', component: ({ kind, slug }: { kind: string; slug: string }) => <span data-testid="catalog-icon">{`${kind}:${slug}`}</span> }]
      : [],
}));
vi.mock('./api', () => ({
  useIntegrations: () => ({ isLoading: false, isError: false, data }),
  useSaveIntegration: () => mutation,
  useTestIntegration: () => ({ ...mutation, data: testResult }),
  useRemoveIntegration: () => mutation,
  useOrgRepos: () => ({ isLoading: false, data: repos }),
  useSetPolling: () => mutation,
  usePollIntegrationNow: () => mutation,
}));
vi.mock('./connect/IntegrationWizard', () => ({ IntegrationWizard: ({ slug, open }: { slug: string; open: boolean }) => (open ? <p>{`wizard:${slug}`}</p> : null) }));
const { IntegrationsPanel } = await import('./IntegrationsPanel');
const { IntegrationView } = await import('./IntegrationView');

afterEach(() => {
  cleanup();
  navigate.mockClear();
  mutation.mutate.mockClear();
  repos = [];
  testResult = undefined;
  modulesOff = new Set();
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

  it('lists installed integrations with a secondary way to more, unavailable ones last and explained', () => {
    data = [summary({ slug: 'jira', name: 'Jira', available: false, configured: false }), summary({ slug: 'sentry', name: 'Sentry', enabled: false })];
    render(<IntegrationsPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Przeglądaj integracje w Marketplace/ }));
    expect(navigate).toHaveBeenCalledWith({ to: '/marketplace', search: { tab: 'app' } });
    const rows = screen.getAllByRole('link');
    expect(rows.map((r) => r.getAttribute('href'))).toEqual(['/settings?tab=automations-integrations&integration=sentry', '/settings?tab=automations-integrations&integration=jira']);
    screen.getByText('Wyłączona');
    screen.getByText('Niedostępna');
    expect(screen.queryByRole('button', { name: 'Zapisz' })).toBeNull();
    expect(screen.getAllByTestId('catalog-icon').map((e) => e.textContent)).toEqual(['app:sentry', 'app:jira']);
  });

  it('PLQ-949: the wizard opens from a row that is not set up, from the form and when nothing is installed', () => {
    data = [summary({ configured: false })];
    const list = render(<IntegrationsPanel />);
    screen.getByRole('button', { name: 'Połącz Sentry' });
    fireEvent.click(screen.getByRole('button', { name: 'Połącz GitHub' }));
    screen.getByText('wizard:github');
    list.unmount();
    data = [];
    const empty = render(<IntegrationsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Połącz Sentry' }));
    screen.getByText('wizard:sentry');
    empty.unmount();
    data = [summary({})];
    render(<IntegrationView id="github" />);
    fireEvent.click(screen.getByRole('button', { name: 'Skonfiguruj krok po kroku' }));
    screen.getByText('wizard:github');
  });

  it('PLQ-949: no wizard while the module of the integration is off', () => {
    modulesOff = new Set(['integrations-github', 'integrations-sentry']);
    data = [summary({ configured: false })];
    render(<IntegrationsPanel />);
    expect(screen.queryByRole('button', { name: /Połącz/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'GitHub' }).getAttribute('href')).toBe('/settings?tab=automations-integrations&integration=github');
  });

  it('says that an integration is set up and on, not that it is connected: the token was not tested (PLQ-948)', () => {
    data = [summary({})];
    render(<IntegrationsPanel />);
    screen.getByText('Skonfigurowana i włączona');
    expect(screen.queryByText('Połączono')).toBeNull();
  });

  it('explains an integration whose plugin is missing and lets an admin disconnect it', () => {
    data = [summary({ slug: 'jira', name: 'Jira', available: false })];
    render(<IntegrationView id="jira" />);
    screen.getByRole('heading', { level: 1, name: /Jira/ });
    screen.getByText(/plugin nie jest dostępny na tym serwerze/);
    expect(screen.getByRole('link', { name: 'Marketplace' }).getAttribute('href')).toBe('/marketplace/item/app/jira');
    expect(screen.queryByRole('button', { name: 'Zapisz' })).toBeNull();
    screen.getByRole('button', { name: 'Wyłącz' });
  });

  it('a link to an integration that is not installed says so', () => {
    data = [];
    render(<IntegrationView id="github" />);
    screen.getByText('Ta integracja nie jest zainstalowana');
  });

  it('PLQ-599: shows the Sentry mapping read-only with a link to Projects; older rows can only be removed', () => {
    repos = [{ projectId: P2, name: 'panel', primary: true, sentryProject: 'admin-panel', githubRepo: null }];
    data = [summary({ slug: 'sentry', name: 'Sentry', settings: { projects: [{ projectId: P2, sentryProject: 'shop' }] } })];
    render(<IntegrationView id="sentry" />);
    screen.getByText('Projekty Sentry');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Dodaj powiązanie/ })).toBeNull();
    screen.getByText('Starsze powiązanie');
    screen.getByText('admin-panel');
    screen.getByText(/repozytorium panel/);
    screen.getByText(/cały projekt/);
    screen.getByText('Nieużywane');
    expect(screen.getByRole('link', { name: /Ustawienia projektów/ }).getAttribute('href')).toBe('/settings?tab=projects');
    fireEvent.click(screen.getByRole('button', { name: 'Usuń starsze powiązanie shop' }));
    expect(mutation.mutate).toHaveBeenCalledWith({ slug: 'sentry', settings: { projects: [] } }, expect.anything());
  });

  it('PLQ-668: a passing test with unsaved changes says it is not saved and the webhook needs Save; the hint goes after Save', () => {
    const github = (updatedAt: string | null, configured: boolean) =>
      summary({
        configured,
        enabled: configured,
        updatedAt,
        fields: [{ key: 'webhookSecret', label: 'Webhook secret', type: 'secret', required: true }],
        webhookUrl: 'https://hive.example/api/webhooks/github/org1',
        webhookEvents: ['issues'],
      });
    data = [github(null, false)];
    testResult = { ok: true, message: 'Token OK' };
    const { rerender } = render(<IntegrationView id="github" />);
    screen.getByText(/Dostarczenia na ten adres są przyjmowane dopiero po zapisaniu/);
    expect(screen.queryByText('Jeszcze nie zapisano: kliknij Zapisz.')).toBeNull();
    fireEvent.change(screen.getByLabelText(/Webhook secret/), { target: { value: 's3cret' } });
    const status = screen.getByRole('status');
    within(status).getByText('Jeszcze nie zapisano: kliknij Zapisz.');
    within(status).getByText(/zacznie działać dopiero po zapisaniu/);
    within(status).getByText('https://hive.example/api/webhooks/github/org1');
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz' }));
    expect(mutation.mutate).toHaveBeenCalledWith({ slug: 'github', enabled: true, settings: { webhookSecret: 's3cret' } }, expect.anything());
    data = [github('2026-12-11T10:00:00.000Z', true)];
    rerender(<IntegrationView id="github" />);
    within(screen.getByRole('status')).getByText('Token OK');
    expect(screen.queryByText('Jeszcze nie zapisano: kliknij Zapisz.')).toBeNull();
    expect(screen.queryByText(/zacznie działać dopiero po zapisaniu/)).toBeNull();
    expect(screen.queryByText(/Dostarczenia na ten adres są przyjmowane dopiero po zapisaniu/)).toBeNull();
  });

  it('PLQ-668: a failed test or a test without changes shows no save hint', () => {
    data = [summary({ fields: [{ key: 'token', label: 'Token', type: 'secret', required: true }] })];
    testResult = { ok: true, message: 'Token OK' };
    const { rerender } = render(<IntegrationView id="github" />);
    expect(screen.queryByText('Jeszcze nie zapisano: kliknij Zapisz.')).toBeNull();
    testResult = { ok: false, message: 'Bad credentials' };
    rerender(<IntegrationView id="github" />);
    fireEvent.change(screen.getByLabelText(/Token/), { target: { value: 'x' } });
    screen.getByText('Test nieudany');
    expect(screen.queryByText('Jeszcze nie zapisano: kliknij Zapisz.')).toBeNull();
  });

  it('PLQ-945: an integration that is not set up has no switch and says that saving turns it on', () => {
    const github = { webhookUrl: 'https://hive.example/hook', webhookEvents: ['pull_request.opened'] };
    data = [summary({ ...github, configured: false, enabled: true })];
    const { rerender } = render(<IntegrationView id="github" />);
    screen.getByText('Nie skonfigurowano');
    screen.getByText('Zapisanie ją włączy.');
    expect(screen.queryByRole('switch', { name: /integrację/ })).toBeNull();
    screen.getByText(/adres powyżej/);
    data = [summary({ ...github, enabled: true })];
    rerender(<IntegrationView id="github" />);
    screen.getByText('Skonfigurowana i włączona');
    expect(screen.queryByText('Zapisanie ją włączy.')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Wyłącz integrację' }).getAttribute('aria-checked')).toBe('true');
  });
});
