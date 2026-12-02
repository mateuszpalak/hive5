import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Device, DeviceLocalSessions } from '@hive/contracts';

/** PLQ-544, PLQ-545 (D54): Orca sessions in the runners module: gate, notices, live view or read-only preview, the device switches. */

const h = vi.hoisted(() => {
  const state = { orca: false, capability: true as boolean | null, live: true as boolean | null };
  const features = () => [{ id: 'orca', name: 'Orca integration', description: '', platforms: ['web', 'desktop'], default: false, orgEnabled: true, userEnabled: state.orca, enabled: state.orca }];
  const isFeatureOn = (list: { id: string; enabled: boolean }[], id: string) => list.find((f) => f.id === id)?.enabled ?? false;
  return { state, features, isFeatureOn, get: vi.fn(), patch: vi.fn(), push: vi.fn(), dismiss: vi.fn(), success: vi.fn() };
});
const { get, patch, push, dismiss } = h;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => h.get(...a), patch: (...a: unknown[]) => h.patch(...a) },
  useSession: () => ({ org: { id: 'org-1' }, user: { id: 'u1' } }),
  useWsEvent: vi.fn(),
  useServerCapability: (id: string) => (id === 'orca-import' ? h.state.capability : id === 'orca-live' || id === 'orca-export' ? h.state.live : true),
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
// the live terminal itself (xterm.js) is the herdr view's, tested there
vi.mock('./HerdrLiveView', () => ({
  HerdrLiveView: (p: { texts?: { connecting: string }; session: { id: string } }) => <div data-testid="live-view" data-connecting={p.texts?.connecting} data-session={p.session.id} />,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useParams: () => ({ deviceId: 'd1', sessionId: 'orca:local:term_25e1785c' }),
  useRouterState: () => '/dashboard',
}));

import { blockedOrcaNotices, orcaPreviewLink } from './orca';
import { OrcaNoticeWatcher } from './HerdrNotices';
import { OrcaPreviewPage } from './OrcaPreviewPage';
import { OrcaToggle } from './OrcaSettings';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

const devices = (status: 'blocked' | 'working' = 'blocked', live = false): DeviceLocalSessions[] => [
  {
    source: 'orca',
    deviceId: 'd1',
    deviceName: 'Laptop',
    online: true,
    available: true,
    error: null,
    updatedAt: null,
    live,
    version: '1.4.269',
    sessions: [
      {
        id: 'orca:local:term_25e1785c',
        source: 'orca',
        workspace: 'local',
        paneId: 'term_25e1785c',
        workspaceId: 'shop',
        tabId: 'tab-claude',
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
  get.mockImplementation(async (url: string) => (url.includes('/screen') ? { text: '● I changed the redirect.\nDo you want to run the migration?' } : { devices: devices(status, live) }));

afterEach(() => {
  cleanup();
  get.mockReset();
  patch.mockReset();
  push.mockReset();
  dismiss.mockReset();
  h.success.mockReset();
  h.state.orca = false;
  h.state.capability = true;
  h.state.live = true;
});

describe('Orca notices', () => {
  it('a waiting Orca agent becomes a sticky notice that opens its preview', () => {
    const [n] = blockedOrcaNotices(devices(), new Date('2026-12-02T08:00:00Z'));
    expect(n).toMatchObject({ key: 'orca:d1:orca:local:term_25e1785c', kind: 'orca', sticky: true, title: 'Orca: claude czeka', body: 'Fix the login redirect · Laptop' });
    expect(n!.link).toBe(orcaPreviewLink('d1', 'orca:local:term_25e1785c'));
    expect(n!.link).toBe('/orca/d1/orca%3Alocal%3Aterm_25e1785c');
    expect(blockedOrcaNotices(devices('working'))).toEqual([]);
  });

  it('nothing is asked for and nothing is pushed while the Orca feature is off (D54)', async () => {
    respond();
    wrap(<OrcaNoticeWatcher />);
    await new Promise((r) => setTimeout(r, 30));
    expect(get).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('with the feature on, a blocked agent reaches the Notice Island', async () => {
    h.state.orca = true;
    respond();
    wrap(<OrcaNoticeWatcher />);
    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledWith('/api/runners/local-sessions?source=orca');
    expect(push.mock.calls[0]![0]).toMatchObject({ kind: 'orca', title: 'Orca: claude czeka' });
  });
});

describe('OrcaPreviewPage', () => {
  it('says the integration is off and asks for nothing', async () => {
    respond();
    wrap(<OrcaPreviewPage />);
    expect(await screen.findByText('Integracja z Orca jest wyłączona')).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  });

  it("shows the terminal's screen read-only, with the state chip and where to answer", async () => {
    h.state.orca = true;
    respond();
    wrap(<OrcaPreviewPage />);
    expect((await screen.findByTestId('orca-screen')).textContent).toContain('Do you want to run the migration?');
    expect(get).toHaveBeenCalledWith('/api/runners/local-sessions/d1/screen?source=orca&sessionId=orca%3Alocal%3Aterm_25e1785c&lines=200');
    expect(screen.getByText('czeka na Ciebie').closest('[data-tone]')?.getAttribute('data-tone')).toBe('waiting');
    expect(screen.getByText('tylko podgląd')).toBeTruthy();
    expect(screen.getByText(/Odpowiedz agentowi w Orca/)).toBeTruthy();
    expect(screen.getByText(/poza rozliczeniem Hive5/)).toBeTruthy();
    // read-only: no way to type or take control; the device is too old for the live view
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText(/Przejmij sterowanie/)).toBeNull();
    expect(screen.queryByTestId('live-view')).toBeNull();
    expect(screen.getByText(/nie pokazuje jeszcze terminali Orca na żywo/)).toBeTruthy();
  });

  it('opens the live view when the server and the device relay it (PLQ-545)', async () => {
    h.state.orca = true;
    respond('blocked', true);
    wrap(<OrcaPreviewPage />);
    const view = await screen.findByTestId('live-view');
    expect(view.getAttribute('data-connecting')).toBe('Łączę z terminalem w Orca…');
    expect(view.getAttribute('data-session')).toBe('orca:local:term_25e1785c');
    expect(screen.queryByText('tylko podgląd')).toBeNull();
    expect(screen.getByText(/poza rozliczeniem Hive5/)).toBeTruthy();
    expect(get).not.toHaveBeenCalledWith(expect.stringContaining('/screen'));
  });

  it('keeps the preview on a server without the Orca live relay', async () => {
    h.state.orca = true;
    h.state.live = null;
    respond('blocked', true);
    wrap(<OrcaPreviewPage />);
    expect(await screen.findByTestId('orca-screen')).toBeTruthy();
    expect(screen.queryByTestId('live-view')).toBeNull();
    expect(screen.queryByText(/nie pokazuje jeszcze terminali Orca na żywo/)).toBeNull();
  });
});

describe('OrcaToggle', () => {
  const device = { id: 'd1', integrations: { herdr: { export: false, import: false }, orca: { export: false, import: false } } } as unknown as Device;

  it('switches the Orca import and the export separately on the server', async () => {
    patch.mockResolvedValue({ device });
    wrap(<OrcaToggle device={device} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Pokazuj sesje z Orca' }));
    await vi.waitFor(() => expect(patch).toHaveBeenCalledWith('/api/runners/devices/d1', { integrations: { orca: { export: false, import: true } } }));
    fireEvent.click(screen.getByRole('switch', { name: 'Pokazuj sesje w Orca' }));
    await vi.waitFor(() => expect(patch).toHaveBeenCalledWith('/api/runners/devices/d1', { integrations: { orca: { export: true, import: false } } }));
    await vi.waitFor(() => expect(h.success).toHaveBeenCalled());
  });

  it('cannot be switched on a server without Orca', () => {
    h.state.capability = null;
    wrap(<OrcaToggle device={device} />);
    expect((screen.getByRole('switch', { name: 'Pokazuj sesje z Orca' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('switch', { name: 'Pokazuj sesje w Orca' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('note').textContent).toContain('Serwer Hive5 nie obsługuje jeszcze integracji z Orca');
  });

  it('keeps the export off on a server that cannot store it', () => {
    h.state.live = null;
    wrap(<OrcaToggle device={device} />);
    expect((screen.getByRole('switch', { name: 'Pokazuj sesje w Orca' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('switch', { name: 'Pokazuj sesje z Orca' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
