import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Device, DeviceUpdate } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const post = vi.fn();
const patch = vi.fn();

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a) },
  platform: { serverUrl: () => 'https://hive.test' },
  useSession: () => ({ org: { id: 'o' }, user: { id: 'u' } }),
  useWsEvent: () => undefined,
}));

const { DeviceUpdateRow, UpdateAllButton, UPGRADE_COMMAND } = await import('./DeviceUpdate');

const device = (update: Partial<DeviceUpdate>, over: Partial<Device> = {}): Device => ({
  id: 'd1',
  orgId: 'o',
  ownerId: 'u',
  name: 'VPS',
  os: 'Linux',
  online: true,
  sharedWith: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: null,
  revokedAt: null,
  update: { state: 'idle', release: null, error: null, newVersion: '0.3.0', supported: true, automatic: false, ...update },
  ...over,
});
const wrap = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

beforeEach(() => {
  setLocalePreference('en');
  post.mockResolvedValue({});
  patch.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  post.mockReset();
  patch.mockReset();
  setLocalePreference('pl');
});

describe('updating a runner from the app (PLQ-995)', () => {
  it('offers the newer version and asks the device for it', async () => {
    wrap(<DeviceUpdateRow device={device({})} />);
    expect(screen.getByText('Version 0.3.0 available')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Update VPS' }));
    await waitFor(() => expect(post.mock.calls[0]!.slice(0, 2)).toEqual(['/api/runners/devices/d1/update', { cancel: false }]));
  });

  it('says that it waits for the agents and lets the owner cancel', async () => {
    wrap(<DeviceUpdateRow device={device({ state: 'waiting' })} />);
    expect(screen.getByText('Updates when its agents finish')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(post.mock.calls[0]![1]).toEqual({ cancel: true }));
  });

  it('says why an update failed and offers another try', () => {
    wrap(<DeviceUpdateRow device={device({ state: 'failed', error: 'start' })} />);
    expect(screen.getByText(/the previous one is back/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update VPS' }).textContent).toBe('Try again');
  });

  it('shows the command for a server that has no update helper yet', () => {
    wrap(<DeviceUpdateRow device={device({ supported: false })} />);
    expect(screen.getByTestId('device-upgrade-command').textContent).toContain(UPGRADE_COMMAND);
    expect(screen.queryByRole('button', { name: 'Update VPS' })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('shows nothing when a device without the helper is up to date', () => {
    wrap(<DeviceUpdateRow device={device({ newVersion: null, supported: false })} />);
    expect(screen.queryByTestId('device-update')).toBeNull();
  });

  it('keeps automatic updates off until the owner switches them on', async () => {
    wrap(<DeviceUpdateRow device={device({ newVersion: null })} />);
    const automatic = screen.getByRole('switch', { name: 'Update by itself when nothing runs' });
    expect(automatic.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(automatic);
    await waitFor(() => expect(patch.mock.calls[0]!.slice(0, 2)).toEqual(['/api/runners/devices/d1', { automaticUpdates: true }]));
  });

  it('updates all only when several devices can be updated now', async () => {
    const two = [device({}), device({ state: 'failed', error: 'download' }, { id: 'd2' }), device({ state: 'updating' }, { id: 'd3' }), device({}, { id: 'd4', online: false })];
    wrap(<UpdateAllButton devices={two} />);
    fireEvent.click(screen.getByRole('button', { name: 'Update all (2)' }));
    await waitFor(() => expect(post.mock.calls.map((c) => String(c[0]))).toEqual(['/api/runners/devices/d1/update', '/api/runners/devices/d2/update']));
    cleanup();
    wrap(<UpdateAllButton devices={two.slice(0, 1)} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
