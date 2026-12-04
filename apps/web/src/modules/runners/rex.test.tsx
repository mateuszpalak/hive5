import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Device, DeviceLocalSessions } from '@hive/contracts';

/** PLQ-547 (D54): Rex sessions in the runners module, an experiment: gate, notices, the session page (live or preview), the device switches. */

const h = vi.hoisted(() => {
  const state = { rex: false, capability: true as boolean | null };
  const features = () => [{ id: 'rex', name: 'Rex integration', description: '', platforms: ['web', 'desktop'], default: false, orgEnabled: true, userEnabled: state.rex, enabled: state.rex }];
  const isFeatureOn = (list: { id: string; enabled: boolean }[], id: string) => list.find((f) => f.id === id)?.enabled ?? false;
  return { state, features, isFeatureOn, get: vi.fn(), patch: vi.fn(), push: vi.fn(), dismiss: vi.fn(), success: vi.fn(), liveProps: vi.fn() };
});
const { get, patch, push } = h;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => h.get(...a), patch: (...a: unknown[]) => h.patch(...a) },
  useSession: () => ({ org: { id: 'org-1' }, user: { id: 'u1' } }),
  useWsEvent: vi.fn(),
  useServerCapability: (id: string) => (id === 'rex' ? h.state.capability : true),
  useFeatures: () => ({ features: h.features(), isLoading: false }),
  useFeature: (id: string) => h.isFeatureOn(h.features(), id),
  isFeatureOn: h.isFeatureOn,
  isLinkOnScreen: () => false,
  noticeIsland: { push: (...a: unknown[]) => h.push(...a), dismiss: (...a: unknown[]) => h.dismiss(...a) },
  platform: { core: { available: false } },
}));
vi.mock('@/ui', async () => ({
  ...(await vi.importActual<object>('@/ui')),
  toast: { success: (...a: unknown[]) => h.success(...a), error: vi.fn() },
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search }: { children: React.ReactNode; to?: string; search?: { tab?: string } }) => <a href={search?.tab ? `${to}?tab=${search.tab}` : to}>{children}</a>,
  useParams: () => ({ deviceId: 'd1', sessionId: 'rex:local:01a10d99-0c06' }),
  useRouterState: () => '/dashboard',
}));
// the shared live view (xterm) is herdr's, tested there; here only what the Rex page hands it
vi.mock('./HerdrLiveView', () => ({
  HerdrLiveView: (props: { deviceId: string; session: { id: string }; texts?: { connecting: string; hintControl: (a: string) => string } }) => {
    h.liveProps(props);
    return <p data-testid="live-view">{props.texts?.connecting}</p>;
  },
}));

import { blockedRexNotices, rexLink } from './rex';
import { RexNoticeWatcher } from './HerdrNotices';
import { RexSessionPage } from './RexSessionPage';
import { RexToggles } from './RexSettings';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

const devices = (status: 'blocked' | 'working' = 'blocked', live = false): DeviceLocalSessions[] => [
  {
    source: 'rex',
    deviceId: 'd1',
    deviceName: 'Laptop',
    online: true,
    available: true,
    error: null,
    updatedAt: null,
    live,
    version: '0.1.0',
    sessions: [
      {
        id: 'rex:local:01a10d99-0c06',
        source: 'rex',
        workspace: 'local',
        paneId: '01a10d99-0c06',
        workspaceId: 'Research',
        tabId: 'w1',
        agent: 'claude',
        title: 'Fix the login redirect',
        status,
        cwd: '/home/ala/src/shop',
        focused: false,
      },
    ],
  },
];

const respond = (status: 'blocked' | 'working' = 'blocked', live = false) =>
  get.mockImplementation(async (url: string) => (url.includes('/screen') ? { text: '● I changed the redirect.\nDo you want to proceed?' } : { devices: devices(status, live) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.state.rex = false;
  h.state.capability = true;
});

describe('Rex notices', () => {
  it('a waiting Rex agent becomes a sticky notice that opens its page', () => {
    const [n] = blockedRexNotices(devices(), new Date('2026-12-02T08:00:00Z'));
    expect(n).toMatchObject({ key: 'rex:d1:rex:local:01a10d99-0c06', kind: 'rex', sticky: true, title: 'Rex: claude czeka', body: 'Fix the login redirect · Laptop' });
    expect(n!.link).toBe(rexLink('d1', 'rex:local:01a10d99-0c06'));
    expect(n!.link).toBe('/rex/d1/rex%3Alocal%3A01a10d99-0c06');
    expect(blockedRexNotices(devices('working'))).toEqual([]);
  });

  it('nothing is asked for and nothing is pushed while the Rex feature is off (D54)', async () => {
    respond();
    wrap(<RexNoticeWatcher />);
    await new Promise((r) => setTimeout(r, 30));
    expect(get).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('with the feature on, a blocked agent reaches the Notice Island', async () => {
    h.state.rex = true;
    respond();
    wrap(<RexNoticeWatcher />);
    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledWith('/api/runners/local-sessions?source=rex');
    expect(push.mock.calls[0]![0]).toMatchObject({ kind: 'rex', title: 'Rex: claude czeka' });
  });

  it('a server without Rex is never asked', async () => {
    h.state.rex = true;
    h.state.capability = null;
    respond();
    wrap(<RexNoticeWatcher />);
    await new Promise((r) => setTimeout(r, 30));
    expect(get).not.toHaveBeenCalled();
  });
});

describe('RexSessionPage', () => {
  it('says the integration is off and asks for nothing', async () => {
    respond();
    wrap(<RexSessionPage />);
    expect(await screen.findByText('Integracja z Rex jest wyłączona')).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
    // PLQ-598: both steps to turn it on: the experimental feature, then the switch for a device
    expect(screen.getByRole('link', { name: 'Otwórz funkcje eksperymentalne' }).getAttribute('href')).toBe('/settings?tab=experimental');
    expect(screen.getByRole('link', { name: 'Otwórz urządzenia' }).getAttribute('href')).toBe('/settings?tab=devices');
  });

  it('a device that relays the live view gets it, with Rex words', async () => {
    h.state.rex = true;
    respond('blocked', true);
    wrap(<RexSessionPage />);
    expect((await screen.findByTestId('live-view')).textContent).toBe('Łączę z sesją w Rex…');
    const props = h.liveProps.mock.calls[0]![0] as { deviceId: string; session: { id: string }; texts: { hintControl: (a: string) => string } };
    expect([props.deviceId, props.session.id]).toEqual(['d1', 'rex:local:01a10d99-0c06']);
    expect(props.texts.hintControl('claude')).toContain('w Rex');
    expect(screen.queryByText('tylko podgląd')).toBeNull();
    expect(screen.getByText(/poza rozliczeniem Hive5/)).toBeTruthy();
  });

  it('otherwise the preview: the block text, the state chip and where to answer', async () => {
    h.state.rex = true;
    respond();
    wrap(<RexSessionPage />);
    expect((await screen.findByTestId('rex-screen')).textContent).toContain('Do you want to proceed?');
    expect(get).toHaveBeenCalledWith('/api/runners/local-sessions/d1/screen?source=rex&sessionId=rex%3Alocal%3A01a10d99-0c06&lines=200');
    expect(screen.getByText('czeka na Ciebie').closest('[data-tone]')?.getAttribute('data-tone')).toBe('waiting');
    expect(screen.getByText('tylko podgląd')).toBeTruthy();
    expect(screen.getByText(/Odpowiedz agentowi w Rex/)).toBeTruthy();
    expect(screen.queryByTestId('live-view')).toBeNull();
  });
});

describe('RexToggles', () => {
  const device = { id: 'd1', integrations: { herdr: { export: false, import: false }, orca: { export: false, import: false }, rex: { export: false, import: true } } } as unknown as Device;

  it('switches each direction on the server, keeping the other', async () => {
    patch.mockResolvedValue({ device });
    wrap(<RexToggles device={device} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Pokazuj sesje w Rex' }));
    await vi.waitFor(() => expect(patch).toHaveBeenCalledWith('/api/runners/devices/d1', { integrations: { rex: { export: true, import: true } } }));
    await vi.waitFor(() => expect(h.success).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('switch', { name: 'Pokazuj sesje z Rex' }));
    await vi.waitFor(() => expect(patch).toHaveBeenCalledWith('/api/runners/devices/d1', { integrations: { rex: { export: false, import: false } } }));
  });

  it('cannot be switched on a server without Rex', () => {
    h.state.capability = null;
    wrap(<RexToggles device={device} />);
    for (const name of ['Pokazuj sesje w Rex', 'Pokazuj sesje z Rex']) expect((screen.getByRole('switch', { name }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('note').textContent).toContain('Serwer Hive5 nie obsługuje jeszcze integracji z Rex');
  });
});
