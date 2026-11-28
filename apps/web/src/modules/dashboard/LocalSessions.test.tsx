import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DeviceLocalSessions, LocalSession } from '@hive/contracts';

const get = vi.fn();
vi.mock('@/shell', () => ({
  api: { get: (...a: unknown[]) => get(...a) },
  useSession: () => ({ org: { id: 'org-1' } }),
  useWsEvent: vi.fn(),
}));

import { attachCommand, deviceHint, LocalSessionsSection, shortCwd } from './LocalSessions';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  get.mockReset();
});

const pane = (extra: Partial<LocalSession> = {}): LocalSession => ({
  id: 'herdr:default:w1:p1',
  source: 'herdr',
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
  it('builds the herdr attach command and short labels', () => {
    expect(attachCommand(pane())).toBe('herdr agent attach w1:p1');
    expect(attachCommand(pane({ herdrSession: 'praca', paneId: 'w2:p3' }))).toBe('herdr --session praca agent attach w2:p3');
    // herdr core (the Herdr app)
    expect(attachCommand(pane({ herdrSession: 'hc', paneId: 'minipc/t10' }))).toBe('hc attach minipc/t10');
    expect(attachCommand(pane({ herdrSession: 'hc-work', paneId: 't3' }))).toBe('HC_SESSION=work hc attach t3');
    expect(shortCwd('/Users/ala/code/hive/')).toBe('hive');
    expect(shortCwd(null)).toBeNull();
    expect(deviceHint(device())).toBeNull();
    expect(deviceHint(device({ online: false }))).toBe('MacBook Ali jest offline');
    expect(deviceHint(device({ available: false, error: 'herdr nie działa na tym komputerze' }))).toBe('MacBook Ali: herdr nie działa na tym komputerze');
  });
});

describe('LocalSessionsSection', () => {
  it('renders nothing until a device has the import on', async () => {
    get.mockResolvedValue({ devices: [] });
    const { container } = wrap(<LocalSessionsSection />);
    await vi.waitFor(() => expect(get).toHaveBeenCalledWith('/api/runners/local-sessions'));
    expect(container.textContent).toBe('');
  });

  it('lists herdr agents with their state and opens a read-only view', async () => {
    get.mockImplementation(async (url: string) =>
      url === '/api/runners/local-sessions'
        ? { devices: [device({ sessions: [pane(), pane({ id: 'herdr:default:w1:p2', paneId: 'w1:p2', title: null, agent: 'codex', status: 'blocked', cwd: null })] })] }
        : { text: '> claude\nGotowe.' },
    );
    wrap(<LocalSessionsSection />);
    expect(await screen.findByText('refaktor logowania')).toBeTruthy();
    expect(screen.getByText('W herdr')).toBeTruthy();
    expect(screen.getByText('claude · hive')).toBeTruthy();
    expect(screen.getByText('pracuje…')).toBeTruthy();
    // title falls back to the agent; blocked stands out
    expect(screen.getByText('czeka na Ciebie')).toBeTruthy();
    fireEvent.click(screen.getByText('refaktor logowania'));
    expect(await screen.findByText(/Gotowe\./)).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/runners/local-sessions/d1/screen?sessionId=herdr%3Adefault%3Aw1%3Ap1&lines=200');
    expect(screen.getByText('herdr agent attach w1:p1')).toBeTruthy();
  });

  it('explains an empty list', async () => {
    get.mockResolvedValue({ devices: [device({ sessions: [], available: false, error: 'herdr nie działa na tym komputerze' })] });
    wrap(<LocalSessionsSection />);
    expect(await screen.findByText('MacBook Ali: herdr nie działa na tym komputerze')).toBeTruthy();
  });
});
