import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { localSessionsResponseSchema, type DeviceLocalSessions, type LocalSession } from '@hive/contracts';

const get = vi.fn();
let capability: boolean | null = true;
let herdr = true;
let orca = true;
let orcaCapability: boolean | null = true;
let rex = true;
let rexCapability: boolean | null = true;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a) },
  useSession: () => ({ org: { id: 'org-1' } }),
  useWsEvent: vi.fn(),
  useServerCapability: (id: string) => (id === 'orca-import' ? orcaCapability : id === 'rex' ? rexCapability : capability),
  useFeature: (id: string) => (id === 'herdr' && herdr) || (id === 'orca' && orca) || (id === 'rex' && rex),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, params, children, className }: { to: string; params: Record<string, string>; children: React.ReactNode; className?: string }) => (
    <a href={Object.entries(params).reduce((p, [k, v]) => p.replace(`$${k}`, encodeURIComponent(v)), to)} className={className}>
      {children}
    </a>
  ),
}));

import { deviceHint, LocalSessionsSection, shortCwd } from './LocalSessions';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  get.mockReset();
  capability = true;
  herdr = true;
  orca = true;
  orcaCapability = true;
  rex = true;
  rexCapability = true;
});

const pane = (extra: Partial<LocalSession> = {}): LocalSession => ({
  id: 'herdr:default:w1:p1',
  source: 'herdr',
  workspace: 'default',
  herdrSession: 'default',
  paneId: 'w1:p1',
  workspaceId: 'w1',
  tabId: 'w1:t1',
  agent: 'claude',
  title: 'refaktor logowania',
  status: 'working',
  cwd: '/Users/ala/code/hive',
  focused: false,
  ...extra,
});

const device = (extra: Partial<DeviceLocalSessions> = {}): DeviceLocalSessions => ({
  deviceId: 'd1',
  deviceName: 'MacBook Ali',
  online: true,
  available: true,
  error: null,
  sessions: [pane()],
  updatedAt: '2026-11-27T22:00:00.000Z',
  ...extra,
});

describe('local sessions helpers', () => {
  it('builds short labels', () => {
    expect(shortCwd('/Users/ala/code/hive/')).toBe('hive');
    expect(shortCwd(null)).toBeNull();
    expect(deviceHint(device())).toBeNull();
    expect(deviceHint(device({ online: false }))).toBe('MacBook Ali jest offline');
    expect(deviceHint(device({ available: false, error: 'herdr nie działa na tym komputerze' }))).toBe('MacBook Ali: herdr nie działa na tym komputerze');
  });
});

describe('LocalSessionsSection', () => {
  it('asks for nothing and shows nothing while the experimental herdr feature is off (D46)', async () => {
    herdr = false;
    get.mockResolvedValue({ devices: [device()] });
    const { container } = wrap(<LocalSessionsSection />);
    await new Promise((r) => setTimeout(r, 30));
    expect(get).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');
  });

  it('renders nothing until a device has the import on', async () => {
    get.mockResolvedValue({ devices: [] });
    const { container } = wrap(<LocalSessionsSection />);
    await vi.waitFor(() => expect(get).toHaveBeenCalledWith('/api/runners/local-sessions', localSessionsResponseSchema));
    expect(container.textContent).toBe('');
  });

  it('lists herdr agents with state chips and links each to its live view (PLQ-470)', async () => {
    get.mockResolvedValue({ devices: [device({ live: true, sessions: [pane(), pane({ id: 'herdr:hc:t5t', paneId: 't5t', title: null, agent: 'codex', status: 'blocked', cwd: null })] })] });
    wrap(<LocalSessionsSection />);
    expect(await screen.findByText('refaktor logowania')).toBeTruthy();
    expect(screen.getByText('W herdr')).toBeTruthy();
    expect(screen.queryByText('· tylko podgląd')).toBeNull();
    expect(screen.getByText('claude · hive')).toBeTruthy();
    expect(screen.getByText('pracuje').closest('[data-tone]')?.getAttribute('data-tone')).toBe('info');
    expect(screen.getByText('czeka na Ciebie').closest('[data-tone]')?.getAttribute('data-tone')).toBe('waiting');
    expect(screen.getByText('refaktor logowania').closest('a')?.getAttribute('href')).toBe('/herdr/d1/herdr%3Adefault%3Aw1%3Ap1');
    expect(screen.getByText('codex', { selector: '.font-medium' }).closest('a')?.getAttribute('href')).toBe('/herdr/d1/herdr%3Ahc%3At5t');
  });

  it('says „tylko podgląd” when the device or the server cannot relay a live view', async () => {
    get.mockResolvedValue({ devices: [device({ live: false })] });
    wrap(<LocalSessionsSection />);
    expect(await screen.findByText('· tylko podgląd')).toBeTruthy();
    cleanup();
    capability = false;
    get.mockResolvedValue({ devices: [device({ live: true })] });
    wrap(<LocalSessionsSection />);
    expect(await screen.findByText('· tylko podgląd')).toBeTruthy();
  });

  it('explains an empty list', async () => {
    get.mockResolvedValue({ devices: [device({ sessions: [], available: false, error: 'herdr nie działa na tym komputerze' })] });
    wrap(<LocalSessionsSection />);
    expect(await screen.findByText('MacBook Ali: herdr nie działa na tym komputerze')).toBeTruthy();
  });
});

const orcaSession = (extra: Partial<LocalSession> = {}): LocalSession => ({
  id: 'orca:local:term_25e1785c',
  source: 'orca',
  workspace: 'local',
  paneId: 'term_25e1785c',
  workspaceId: 'shop',
  tabId: 'tab-claude',
  agent: 'claude',
  title: 'Fix the login redirect',
  status: 'blocked',
  cwd: '/home/ala/src/shop',
  focused: false,
  ...extra,
});

describe('LocalSessionsSection for Orca (PLQ-544)', () => {
  it('asks for nothing while the Orca feature is off or the server does not know Orca (D54)', async () => {
    orca = false;
    get.mockResolvedValue({ devices: [device({ source: 'orca', sessions: [orcaSession()] })] });
    const { container } = wrap(<LocalSessionsSection source="orca" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(get).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');
    cleanup();
    orca = true;
    orcaCapability = null;
    wrap(<LocalSessionsSection source="orca" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(get).not.toHaveBeenCalled();
  });

  it('lists Orca agents under "W Orca", read-only, each linked to its preview', async () => {
    get.mockResolvedValue({
      devices: [
        device({ source: 'orca', live: false, sessions: [orcaSession(), orcaSession({ id: 'orca:local:term_7c0e', paneId: 'term_7c0e', agent: 'codex', title: 'Release notes', status: 'done' })] }),
      ],
    });
    wrap(<LocalSessionsSection source="orca" />);
    expect(await screen.findByText('Fix the login redirect')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/runners/local-sessions?source=orca', localSessionsResponseSchema);
    expect(screen.getByText('W Orca')).toBeTruthy();
    expect(screen.getByText('· tylko podgląd')).toBeTruthy();
    expect(screen.getByText('claude · shop')).toBeTruthy();
    expect(screen.getByText('czeka na Ciebie').closest('[data-tone]')?.getAttribute('data-tone')).toBe('waiting');
    expect(screen.getByText('gotowe').closest('[data-tone]')?.getAttribute('data-tone')).toBe('success');
    expect(screen.getByText('Fix the login redirect').closest('a')?.getAttribute('href')).toBe('/orca/d1/orca%3Alocal%3Aterm_25e1785c');
  });

  it('herdr and Orca sections show their own sessions side by side', async () => {
    get.mockImplementation(async (url: string) => (url.includes('source=orca') ? { devices: [device({ source: 'orca', sessions: [orcaSession()] })] } : { devices: [device({ live: true })] }));
    wrap(
      <>
        <LocalSessionsSection />
        <LocalSessionsSection source="orca" />
      </>,
    );
    expect(await screen.findByText('refaktor logowania')).toBeTruthy();
    expect(await screen.findByText('Fix the login redirect')).toBeTruthy();
    expect(screen.getByText('refaktor logowania').closest('section')?.getAttribute('data-source')).toBe('herdr');
    expect(screen.getByText('Fix the login redirect').closest('section')?.getAttribute('data-source')).toBe('orca');
  });

  it('explains why a device shows no Orca sessions', async () => {
    expect(deviceHint(device({ outdated: true, sessions: [] }), 'orca')).toBe('MacBook Ali ma starszą wersję Hive5 Core: zaktualizuj aplikację, aby zobaczyć jego sesje Orca');
    expect(deviceHint(device({ available: false, sessions: [] }), 'orca')).toBe('Orca nie działa na MacBook Ali');
    get.mockResolvedValue({ devices: [device({ source: 'orca', sessions: [], available: false, error: 'Orca is not running (start the Orca app)' })] });
    wrap(<LocalSessionsSection source="orca" />);
    expect(await screen.findByText('MacBook Ali: Orca is not running (start the Orca app)')).toBeTruthy();
  });
});

describe('LocalSessionsSection for Rex (PLQ-547)', () => {
  const rexSession = (extra: Partial<LocalSession> = {}): LocalSession => ({
    ...orcaSession(),
    id: 'rex:local:01a10d99-0c06',
    source: 'rex',
    paneId: '01a10d99-0c06',
    workspaceId: 'Research',
    ...extra,
  });

  it('asks for nothing while the Rex feature is off or the server does not know Rex (D54)', async () => {
    rex = false;
    get.mockResolvedValue({ devices: [device({ source: 'rex', sessions: [rexSession()] })] });
    const { container } = wrap(<LocalSessionsSection source="rex" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(get).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');
    cleanup();
    rex = true;
    rexCapability = null;
    wrap(<LocalSessionsSection source="rex" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(get).not.toHaveBeenCalled();
  });

  it('lists Rex agents under "W Rex", each linked to its page; live when the device relays it', async () => {
    get.mockResolvedValue({ devices: [device({ source: 'rex', live: true, sessions: [rexSession()] })] });
    wrap(<LocalSessionsSection source="rex" />);
    expect(await screen.findByText('Fix the login redirect')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/runners/local-sessions?source=rex', localSessionsResponseSchema);
    expect(screen.getByText('W Rex')).toBeTruthy();
    expect(screen.queryByText('· tylko podgląd')).toBeNull();
    expect(screen.getByText('Fix the login redirect').closest('a')?.getAttribute('href')).toBe('/rex/d1/rex%3Alocal%3A01a10d99-0c06');
  });

  it('explains why a device shows no Rex sessions', () => {
    expect(deviceHint(device({ outdated: true, sessions: [] }), 'rex')).toBe('MacBook Ali ma starszą wersję Hive5 Core: zaktualizuj aplikację, aby zobaczyć jego sesje Rex');
    expect(deviceHint(device({ available: false, sessions: [] }), 'rex')).toBe('Rex nie działa na MacBook Ali');
  });
});
