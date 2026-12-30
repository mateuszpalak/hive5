import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Device } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const navigate = vi.fn();
const openExternal = vi.fn();
let role: 'member' | 'admin' = 'member';
let devices: Partial<Device>[] | null = [];

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@/app/session', () => ({
  useSession: () => ({ org: { id: 'org-1' }, user: { id: 'u-ola' }, hasRole: (r: string) => r === 'member' || role === 'admin' }),
}));
vi.mock('@/lib/api', () => ({
  api: {
    get: async () => {
      if (devices === null) throw new Error('404');
      return { devices };
    },
  },
}));
vi.mock('@/platform', () => ({ platform: { kind: 'web', openExternal: (u: string) => openExternal(u), absoluteUrl: (p: string) => new URL(p, 'https://hive.example.com').toString() } }));

const { registerModuleSlots } = await import('@/lib/slots');
registerModuleSlots([
  {
    id: 'runners',
    slots: { 'devices.hostRunner': [{ id: 'host', order: 10, component: ({ sshHost }: { sshHost?: string }) => <div data-testid="host-runner-steps">host steps {sshHost ?? 'guess'}</div> }] },
  } as never,
]);
const { DESKTOP_DOWNLOAD_URL, NoDeviceHint, ownDevices, useMyDevicesQuery } = await import('./AddDevice');
const { useDeviceSetup } = await import('./DeviceSetup');
const { markOfferHostRunner } = await import('@/app/offer-host-runner');
const { registerModuleContributions } = await import('@/lib/provides');
registerModuleContributions([{ id: 'runners', provides: { NoDeviceHint } }]);
const { DeviceWaitNotice, formatTimeLeft } = await import('@/app/DeviceWait');

function RenderedDeviceList() {
  const { devices: mine, loading } = useMyDevicesQuery();
  return <output data-testid="rendered-device-list">{loading ? 'loading' : mine ? `${mine.length} own` : 'unavailable'}</output>;
}
const deviceListRendered = (state: '0 own' | '1 own' | 'unavailable') => waitFor(() => expect(screen.getByTestId('rendered-device-list').textContent).toBe(state));

function Setup() {
  const setup = useDeviceSetup();
  return (
    <div>
      {setup.needed && (
        <div data-testid="needed">
          {setup.actions}
          {setup.serverJustInstalled && 'server ready'}
          <button onClick={setup.hide}>hide</button>
        </div>
      )}
      {setup.hostSteps}
      <RenderedDeviceList />
    </div>
  );
}

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  setLocalePreference('en');
  role = 'member';
  devices = [];
  navigate.mockReset();
  openExternal.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLocalePreference('pl');
});

describe('Add a device (PLQ-577, D60)', () => {
  it("counts only the person's own devices that are not revoked (c1)", () => {
    const list = [
      { id: 'a', ownerId: 'u-ola', revokedAt: null },
      { id: 'b', ownerId: 'u-jan', revokedAt: null },
      { id: 'c', ownerId: 'u-ola', revokedAt: '2026-12-01T00:00:00Z' },
    ] as Device[];
    expect(ownDevices(list, 'u-ola').map((d) => d.id)).toEqual(['a']);
  });

  it('shows the card without own devices: the desktop app and "Add server (VPS)"', async () => {
    devices = [{ id: 'b', ownerId: 'u-jan', revokedAt: null }];
    wrap(<Setup />);
    expect(await screen.findByTestId('needed')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Download the desktop app' })[0]!);
    expect(openExternal).toHaveBeenCalledWith(DESKTOP_DOWNLOAD_URL);
    fireEvent.click(screen.getByRole('button', { name: 'Add server (VPS)' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'devices', addVps: 1 } });
    expect(screen.queryByText("Run agents on this server's host")).toBeNull();
  });

  it('is not shown with an own device, without the runners module, or once hidden', async () => {
    devices = [{ id: 'a', ownerId: 'u-ola', revokedAt: null }];
    const { unmount } = wrap(<Setup />);
    await deviceListRendered('1 own');
    expect(screen.queryByTestId('needed')).toBeNull();
    unmount();
    devices = null;
    const second = wrap(<Setup />);
    await deviceListRendered('unavailable');
    expect(screen.queryByTestId('needed')).toBeNull();
    second.unmount();
    devices = [];
    wrap(<Setup />);
    fireEvent.click(await screen.findByRole('button', { name: 'hide' }));
    expect(screen.queryByTestId('needed')).toBeNull();
    cleanup();
    wrap(<Setup />);
    await deviceListRendered('0 own');
    expect(screen.queryByTestId('needed')).toBeNull();
  });

  it('right after the first admin was created it opens the host runner steps (h3)', async () => {
    role = 'admin';
    markOfferHostRunner();
    wrap(<Setup />);
    expect(await screen.findByText(/server ready/)).toBeTruthy();
    expect(screen.getByTestId('host-runner-steps')).toBeTruthy();
    expect(screen.getByRole('button', { name: "Run agents on this server's host" }).getAttribute('aria-expanded')).toBe('true');
  });

  it('PLQ-588: after the VPS wizard the host steps get the SSH host it installed the server on', async () => {
    role = 'admin';
    markOfferHostRunner('root@203.0.113.10');
    wrap(<Setup />);
    expect(await screen.findByText(/server ready/)).toBeTruthy();
    expect(screen.getByTestId('host-runner-steps').textContent).toBe('host steps root@203.0.113.10');
  });

  it('keeps the host steps on screen after the host connected (the provider login is next)', async () => {
    role = 'admin';
    markOfferHostRunner();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Setup />
      </QueryClientProvider>,
    );
    const hostSteps = await screen.findByTestId('host-runner-steps');
    devices = [{ id: 'a', ownerId: 'u-ola', revokedAt: null }];
    await act(() => qc.invalidateQueries());
    await deviceListRendered('1 own');
    expect(screen.getByTestId('host-runner-steps')).toBe(hostSteps);
    expect(screen.queryByTestId('needed')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add server (VPS)' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hide the host steps' }));
    expect(screen.queryByTestId('host-runner-steps')).toBeNull();
  });

  it('a person who already has a device does not get the card back by opening nothing', async () => {
    role = 'admin';
    devices = [{ id: 'a', ownerId: 'u-ola', revokedAt: null }];
    markOfferHostRunner();
    wrap(<Setup />);
    await deviceListRendered('1 own');
    expect(screen.queryByTestId('needed')).toBeNull();
  });

  it('NoDeviceHint appears only for a person without a device', async () => {
    wrap(<NoDeviceHint />);
    expect(await screen.findByTestId('no-device-hint')).toBeTruthy();
    cleanup();
    devices = [{ id: 'a', ownerId: 'u-ola', revokedAt: null }];
    wrap(
      <>
        <NoDeviceHint />
        <RenderedDeviceList />
      </>,
    );
    await deviceListRendered('1 own');
    expect(screen.queryByTestId('no-device-hint')).toBeNull();
  });
});

describe('Waiting for a device (PLQ-577, D60 a1)', () => {
  it('formats the time left', () => {
    expect(formatTimeLeft(20_000)).toBe('less than a minute');
    expect(formatTimeLeft(60_000)).toBe('1 minute');
    expect(formatTimeLeft(29 * 60_000 + 1)).toBe('30 minutes');
    expect(formatTimeLeft(2 * 3_600_000)).toBe('2 h');
    expect(formatTimeLeft(23 * 3_600_000 + 5 * 60_000)).toBe('23 h 5 min');
  });

  it('counts down to the deadline and says what happens then', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));
    wrap(
      <DeviceWaitNotice state="waiting" deadline="2026-12-03T12:30:00Z" actions={<button type="button">Hand off…</button>}>
        The run waits.
      </DeviceWaitNotice>,
    );
    expect(screen.getByText('Waiting for a device')).toBeTruthy();
    expect(screen.getByTestId('wait-countdown').textContent).toMatch(/^It waits 30 minutes more \(until .+\), then it stops and you can hand it off\.$/);
    act(() => {
      vi.setSystemTime(new Date('2026-12-03T12:20:00Z'));
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.getByTestId('wait-countdown').textContent).toMatch(/It waits 10 minutes more/);
    act(() => {
      vi.setSystemTime(new Date('2026-12-03T12:31:00Z'));
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.getByTestId('wait-countdown').textContent).toBe('The wait is over; it stops in a moment.');
    expect(screen.getByRole('button', { name: 'Hand off…' })).toBeTruthy();
  });

  it('blocked: the "No device" chip and, for a person without a device, how to add one', async () => {
    wrap(
      <DeviceWaitNotice state="blocked" noDevice handOff={false}>
        Did not run.
      </DeviceWaitNotice>,
    );
    expect(screen.getByText('No device')).toBeTruthy();
    expect(screen.queryByTestId('wait-countdown')).toBeNull();
    expect(await screen.findByTestId('no-device-hint')).toBeTruthy();
  });
});
