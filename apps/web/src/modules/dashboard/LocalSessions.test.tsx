import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DeviceLocalSessions, LocalSession } from '@hive/contracts';

const get = vi.fn();
let capability: boolean | null = true;
let herdr = true;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a) },
  useSession: () => ({ org: { id: 'org-1' } }),
  useWsEvent: vi.fn(),
  useServerCapability: () => capability,
  useFeature: (id: string) => id === 'herdr' && herdr,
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
    await vi.waitFor(() => expect(get).toHaveBeenCalledWith('/api/runners/local-sessions'));
    expect(container.textContent).toBe('');
  });

  it('lists herdr agents with state chips and links each to its live view (PLQ-470)', async () => {
    get.mockResolvedValue({ devices: [device({ live: true, sessions: [pane(), pane({ id: 'herdr:hc:t5t', paneId: 't5t', title: null, agent: 'codex', status: 'blocked', cwd: null })] })] });
    wrap(<LocalSessionsSection />);
    expect(await screen.findByText('refaktor logowania')).toBeTruthy();
    expect(screen.getByText('W herdr')).toBeTruthy();
    expect(screen.queryByText('· tylko podgląd')).toBeNull();
    expect(screen.getByText('claude · hive')).toBeTruthy();
    // state is a chip with a word; amber (waiting) only when the agent waits for me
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
