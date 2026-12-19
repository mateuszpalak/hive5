import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Device } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const save = vi.fn();
const put = vi.fn();
const success = vi.fn();
const error = vi.fn();

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { put: (...a: unknown[]) => put(...a) },
  platform: { serverUrl: () => 'https://hive.test' },
  useSession: () => ({ org: { id: 'o' }, user: { id: 'u' } }),
  useServerCapability: () => false,
  useWsEvent: () => undefined,
}));
vi.mock('@/ui', async () => ({ ...(await vi.importActual<object>('@/ui')), toast: { success: (...a: unknown[]) => success(...a), error: (...a: unknown[]) => error(...a) } }));

const { MaxRunsSetting, DeviceMaxRuns, maxRunsChoices } = await import('./MaxRuns');

const wrap = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

const local = (current: number) =>
  wrap(<MaxRunsSetting label="Agents at once on this computer" current={current} save={(n) => save(n) as Promise<unknown>} saved={(n) => `This computer now takes ${n} runs at once`} />);

const device = (over: Partial<Device> = {}): Device => ({
  id: 'd1',
  orgId: 'o',
  ownerId: 'u',
  name: 'Mini PC',
  os: 'linux',
  online: true,
  sharedWith: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: null,
  revokedAt: null,
  maxConcurrentRuns: 3,
  maxRunsSettable: true,
  ...over,
});

const select = () => screen.getByLabelText('Agents at once') as HTMLSelectElement;

beforeEach(() => {
  setLocalePreference('en');
  save.mockResolvedValue({});
  put.mockImplementation((_url: string, body: { maxConcurrentRuns: number }) => Promise.resolve({ device: device({ maxConcurrentRuns: body.maxConcurrentRuns }) }));
});
afterEach(() => {
  cleanup();
  for (const f of [save, put, success, error]) f.mockReset();
  setLocalePreference('pl');
});

describe('D81: agents at once on this computer', () => {
  it('offers 1 to 10 and keeps a larger stored value in the list', () => {
    expect(maxRunsChoices(2)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(maxRunsChoices(16)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16]);
  });

  it('shows the current limit and saves a new one', async () => {
    local(2);
    const el = screen.getByLabelText('Agents at once on this computer') as HTMLSelectElement;
    expect(el.value).toBe('2');
    expect(screen.getByRole('option', { name: '2 runs (default)' })).toBeTruthy();
    fireEvent.change(el, { target: { value: '4' } });
    await waitFor(() => expect(success).toHaveBeenCalledWith('This computer now takes 4 runs at once'));
    expect(save).toHaveBeenCalledWith(4);
  });

  it('says when saving failed', async () => {
    save.mockRejectedValue(new Error('Hive5 Core is not running'));
    local(3);
    fireEvent.change(screen.getByLabelText('Agents at once on this computer'), { target: { value: '1' } });
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(error.mock.calls[0]![1]).toEqual({ description: 'Hive5 Core is not running' });
  });

  it('explains that workflow, automation and task runs wait in a queue (D99)', () => {
    local(2);
    expect(screen.getByText(/Runs started by a workflow, an automation or a task wait in a queue/)).toBeTruthy();
    expect(screen.queryByText(/One more is refused as busy/)).toBeNull();
  });
});

describe('D103: agents at once on a remote device', () => {
  it('lets the owner change an online device with a new runner through the server', async () => {
    wrap(<DeviceMaxRuns device={device()} mine />);
    expect(select().value).toBe('3');
    expect(select().disabled).toBe(false);
    fireEvent.change(select(), { target: { value: '6' } });
    await waitFor(() => expect(success).toHaveBeenCalledWith('Mini PC now takes 6 runs at once'));
    expect(put.mock.calls[0]!.slice(0, 2)).toEqual(['/api/runners/devices/d1/max-runs', { maxConcurrentRuns: 6 }]);
  });

  it.each([
    ['an admin looking at another person device', device(), false, 'Only the device owner changes this.'],
    ['an offline device', device({ online: false, maxRunsSettable: null }), true, 'The device is offline. Start it to change this.'],
    ['an older runner', device({ maxRunsSettable: false }), true, 'set maxConcurrentRuns in runner.json on the device and restart the runner.'],
  ])('shows the reported value read-only for %s', (_case, d, mine, hint) => {
    wrap(<DeviceMaxRuns device={d} mine={mine} />);
    expect(select().value).toBe('3');
    expect(select().disabled).toBe(true);
    expect(screen.getByText((text) => text.endsWith(hint))).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
  });

  it('says when a device has not reported its limit yet', () => {
    wrap(<DeviceMaxRuns device={device({ online: false, maxConcurrentRuns: null, maxRunsSettable: null })} mine />);
    expect(screen.getByText('Not reported yet')).toBeTruthy();
  });
});
