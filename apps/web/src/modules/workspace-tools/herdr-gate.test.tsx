import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => {
  const state = { herdr: false };
  const features = () => [{ id: 'herdr', name: 'herdr integration', description: '', platforms: ['web', 'desktop'], default: false, orgEnabled: true, userEnabled: state.herdr, enabled: state.herdr }];
  const isFeatureOn = (list: { id: string; enabled: boolean }[], id: string) => list.find((f) => f.id === id)?.enabled ?? false;
  return { state, features, isFeatureOn, get: vi.fn(), push: vi.fn() };
});
const { get, push } = h;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => h.get(...a) },
  useSession: () => ({ org: { id: 'org-1' }, user: { id: 'u1' } }),
  useWsEvent: vi.fn(),
  useBreadcrumbTail: () => undefined,
  useServerCapability: () => true,
  useFeatures: () => ({ features: h.features(), isLoading: false }),
  useFeature: (id: string) => h.isFeatureOn(h.features(), id),
  isFeatureOn: h.isFeatureOn,
  isLinkOnScreen: () => false,
  noticeIsland: { push: (...a: unknown[]) => h.push(...a), dismiss: vi.fn() },
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useParams: () => ({ deviceId: 'd1', sessionId: 'herdr:hc:p1' }),
  useRouterState: () => '/dashboard',
}));

import { HerdrLivePage } from './HerdrLivePage';
import { ToolNoticeWatcher } from './HerdrNotices';
import { localSessionsResponseSchema } from '@hive/contracts';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

const waiting = {
  devices: [
    {
      deviceId: 'd1',
      deviceName: 'MacBook',
      online: true,
      available: true,
      error: null,
      updatedAt: null,
      live: true,
      sessions: [
        {
          id: 'herdr:hc:p1',
          source: 'herdr',
          workspace: 'hc',
          herdrSession: 'hc',
          paneId: 'p1',
          workspaceId: null,
          tabId: null,
          agent: 'claude',
          title: 'login',
          status: 'blocked',
          cwd: null,
          focused: false,
        },
      ],
    },
  ],
};

afterEach(() => {
  cleanup();
  get.mockReset();
  push.mockReset();
  h.state.herdr = false;
});

describe('herdr off (default)', () => {
  it('the live page says the integration is off and asks the server for nothing', async () => {
    get.mockResolvedValue(waiting);
    wrap(<HerdrLivePage />);
    expect(await screen.findByText('Integracja z herdr jest wyłączona')).toBeTruthy();
    expect(screen.getByText(/Włącz ją w Ustawienia → Eksperymentalne/)).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  });

  it('no Notice Island entry and no request for herdr sessions', async () => {
    get.mockResolvedValue(waiting);
    wrap(<ToolNoticeWatcher source="herdr" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(get).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});

describe('herdr on', () => {
  it('a waiting herdr agent reaches the Notice Island as before', async () => {
    h.state.herdr = true;
    get.mockResolvedValue(waiting);
    wrap(<ToolNoticeWatcher source="herdr" />);
    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledWith('/api/runners/local-sessions', localSessionsResponseSchema);
  });
});
