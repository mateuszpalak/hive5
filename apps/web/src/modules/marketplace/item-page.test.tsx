import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { OrgRole } from '@hive/contracts';
import type { CatalogItemDetail, InstallationView } from './types';

let role: OrgRole = 'member';
let modulesOff = new Set<string>();
const ME = 'u-me';
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({}),
  Link: ({ children, search }: { children: ReactNode; search?: { tab?: string } }) => <a data-tab={search?.tab}>{children}</a>,
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/catalog-keys')>('@/lib/catalog-keys')),
  ApiError: class ApiError extends Error {},
  useModuleEnabled: (id: string) => !modulesOff.has(id),
  useOrgMembers: () => ({ data: { members: [{ userId: 'u-other', user: { name: 'Priya', email: 'priya@example.com' } }] } }),
  useSession: () => ({
    org: { id: 'o1' },
    user: { id: ME },
    hasRole: (r: OrgRole) => (['member', 'admin', 'owner'] as const).indexOf(role) >= (['member', 'admin', 'owner'] as const).indexOf(r),
  }),
}));
vi.mock('./api', () => ({
  useItem: () => ({ data: null, isLoading: false }),
  usePatchInstallation: () => ({ mutate: vi.fn(), isPending: false }),
  useUninstall: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('./InstallDialog', () => ({ InstallDialog: () => null }));
vi.mock('./SettingsForm', () => ({ SettingsForm: () => <p>settings form</p> }));
vi.mock('./templates/NewChannelFromTemplate', () => ({ NewChannelFromTemplateDialog: () => null, ttlLabel: () => '' }));

const { ItemDetail } = await import('./ItemPage');

const installation = (over: Partial<InstallationView> = {}): InstallationView => ({
  id: 'i1',
  orgId: 'o1',
  kind: 'skill',
  slug: 'notes',
  version: '1.0.0',
  enabled: true,
  settings: {},
  installedBy: 'u-other',
  installedAt: '2026-12-05T10:00:00Z',
  updatedAt: '2026-12-05T10:00:00Z',
  source: 'builtin',
  sha256: 'abc',
  explicit: true,
  secretsSet: [],
  name: 'Notes',
  icon: null,
  latestVersion: '1.0.0',
  updateAvailable: false,
  ...over,
});

const item = (over: Partial<CatalogItemDetail> = {}): CatalogItemDetail => ({
  kind: 'skill',
  slug: 'notes',
  name: 'Notes',
  description: 'Meeting notes',
  author: 'Hive5',
  icon: null,
  category: 'general',
  tags: [],
  latestVersion: '1.0.0',
  versions: ['1.0.0'],
  source: 'builtin',
  installed: null,
  updateAvailable: false,
  installable: true,
  codeAvailable: null,
  version: '1.0.0',
  manifest: {},
  sha256: 'abc',
  entry: null,
  content: null,
  files: [],
  dependencies: [],
  dependents: [],
  changelog: [],
  changelogSinceInstalled: [],
  orgItemId: null,
  ...over,
});

const show = (detail: CatalogItemDetail) => render(<ItemDetail item={detail} onVersion={() => {}} />);

describe('Marketplace item page permissions (D74)', () => {
  beforeEach(() => {
    role = 'member';
    modulesOff = new Set();
  });
  afterEach(cleanup);

  it('a member sees Install, without "ask an admin"', () => {
    show(item());
    expect(screen.getByRole('button', { name: 'Zainstaluj' })).toBeTruthy();
    expect(screen.queryByText(/administrator/)).toBeNull();
  });

  it('a member cannot update, turn off or uninstall an item someone else installed (D153)', () => {
    show(item({ version: '1.1.0', latestVersion: '1.1.0', versions: ['1.1.0', '1.0.0'], updateAvailable: true, installed: installation({ updateAvailable: true, latestVersion: '1.1.0' }) }));
    expect(screen.queryByRole('button', { name: 'Aktualizuj do 1.1.0' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Odinstaluj' })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(/Zaktualizować, wyłączyć lub odinstalować może osoba, która zainstalowała/)).toBeTruthy();
  });

  it('the installer updates their installation', () => {
    show(
      item({
        version: '1.1.0',
        latestVersion: '1.1.0',
        versions: ['1.1.0', '1.0.0'],
        updateAvailable: true,
        installed: installation({ installedBy: ME, updateAvailable: true, latestVersion: '1.1.0' }),
      }),
    );
    expect(screen.getByRole('button', { name: 'Aktualizuj do 1.1.0' })).toBeTruthy();
  });

  it('the installer turns their installation off and uninstalls it', () => {
    show(item({ installed: installation({ installedBy: ME }) }));
    expect(screen.getByRole('button', { name: 'Odinstaluj' })).toBeTruthy();
    expect(screen.getByRole('switch')).toBeTruthy();
    expect(screen.queryByText(/Zaktualizować, wyłączyć lub odinstalować może osoba/)).toBeNull();
  });

  it('an admin manages an installation someone else made', () => {
    role = 'admin';
    show(item({ installed: installation() }));
    expect(screen.getByRole('button', { name: 'Odinstaluj' })).toBeTruthy();
    expect(screen.getByRole('switch')).toBeTruthy();
  });

  it('the installer of an automation gets its settings tab; another member does not', () => {
    show(item({ kind: 'automation', installed: installation({ kind: 'automation', installedBy: ME }) }));
    expect(screen.getByRole('tab', { name: /Ustawienia/ })).toBeTruthy();
    cleanup();
    show(item({ kind: 'automation', installed: installation({ kind: 'automation' }) }));
    expect(screen.queryByRole('tab', { name: /Ustawienia/ })).toBeNull();
  });

  it("a member installs an app, but its credentials are an admin's: the page says so and links nowhere", () => {
    show(item({ kind: 'app', installed: installation({ kind: 'app', installedBy: ME }) }));
    expect(screen.getByText(/Dane dostępowe tej aplikacji wpisuje administrator/)).toBeTruthy();
    expect(screen.queryByText(/Skonfiguruj w Ustawienia/)).toBeNull();
    cleanup();
    role = 'admin';
    show(item({ kind: 'app', installed: installation({ kind: 'app' }) }));
    expect(screen.getByText(/Skonfiguruj w Ustawienia/)).toBeTruthy();
    expect(screen.queryByText(/Dane dostępowe tej aplikacji/)).toBeNull();
  });

  it('an admin of an org with the tailscale module on gets a link to the Tailscale settings tab (D98)', () => {
    role = 'admin';
    show(item({ kind: 'app', slug: 'tailscale', name: 'Tailscale', installed: installation({ kind: 'app', slug: 'tailscale' }) }));
    const link = screen.getByText('Skonfiguruj w Ustawienia → Integracje → Tailscale').closest('a');
    expect(link?.dataset.tab).toBe('tailscale');
    expect(screen.queryByText(/Włącz moduł/)).toBeNull();
  });

  it('an admin of an org with the tailscale module off is sent to Settings → Features, not to the Tailscale tab (D98)', () => {
    role = 'admin';
    modulesOff = new Set(['tailscale']);
    show(item({ kind: 'app', slug: 'tailscale', name: 'Tailscale', installed: installation({ kind: 'app', slug: 'tailscale' }) }));
    const link = screen.getByText('Włącz moduł Tailscale w Ustawienia → Funkcje').closest('a');
    expect(link?.dataset.tab).toBe('modules');
    expect(screen.queryByText(/Skonfiguruj w Ustawienia/)).toBeNull();
    expect(document.querySelector('a[data-tab="tailscale"]')).toBeNull();
  });

  it('another app keeps its link to Settings → Integrations whatever modules are off', () => {
    role = 'admin';
    modulesOff = new Set(['tailscale']);
    show(item({ kind: 'app', installed: installation({ kind: 'app' }) }));
    expect(screen.getByText('Skonfiguruj w Ustawienia → Integracje').closest('a')?.dataset.tab).toBe('automations-integrations');
  });

  it('a member does not install an AI provider; an admin does', () => {
    show(item({ kind: 'provider' }));
    expect(screen.queryByRole('button', { name: 'Zainstaluj' })).toBeNull();
    expect(screen.getByText('Providery AI instaluje administrator organizacji.')).toBeTruthy();
    cleanup();
    role = 'admin';
    show(item({ kind: 'provider' }));
    expect(screen.getByRole('button', { name: 'Zainstaluj' })).toBeTruthy();
  });
});

describe('Marketplace item page v2 (PLQ-712)', () => {
  beforeEach(() => {
    role = 'member';
    modulesOff = new Set();
  });
  afterEach(cleanup);

  it('the inspector says who installed the item', () => {
    show(item({ installed: installation() }));
    expect(screen.getByText(/^Priya · /)).toBeTruthy();
  });

  it('lists the installed items that use this one', () => {
    show(item({ installed: installation(), dependents: [{ kind: 'agent', slug: 'code-reviewer', version: '2.1.0' }] }));
    expect(screen.getAllByText('code-reviewer').length).toBeGreaterThan(0);
    expect(screen.getByText('2.1.0')).toBeTruthy();
  });

  it('shows both the update and the installed chip', () => {
    show(item({ version: '1.1.0', latestVersion: '1.1.0', versions: ['1.1.0', '1.0.0'], updateAvailable: true, installed: installation({ updateAvailable: true, latestVersion: '1.1.0' }) }));
    expect(screen.getByText(/Aktualizacja 1\.1\.0|1\.1\.0/, { selector: '[data-tone="working"]' })).toBeTruthy();
    expect(document.querySelector('[data-tone="success"]')).toBeTruthy();
  });
});
