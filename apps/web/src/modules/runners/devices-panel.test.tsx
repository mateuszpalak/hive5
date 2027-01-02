import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Device } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const env = vi.hoisted(() => ({ core: false, openExternal: vi.fn() }));
let devices: Partial<Device>[] = [];

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/app/settings/header-actions')),
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, hasRole: () => true }),
  platform: {
    kind: 'web',
    core: {
      get available() {
        return env.core;
      },
    },
    openExternal: env.openExternal,
    absoluteUrl: (p: string) => `https://hive.example${p}`,
  },
}));
vi.mock('./api', () => ({
  detectOs: () => 'Linux',
  useDevices: () => ({ isLoading: false, data: devices }),
  useRegisterDevice: () => ({}),
  useRevokeDevice: () => ({}),
  useRequestDeviceUpdate: () => ({ mutate: () => undefined, isPending: false }),
}));
vi.mock('./AddVpsDialog', async () => {
  const { AddServerButton } = await vi.importActual<typeof import('./AddVpsDialog')>('./AddVpsDialog');
  return { AddServerButton, AddServerDialog: () => <div role="dialog" aria-label="add server" /> };
});
vi.mock('./ProviderLogin', () => ({ useDeviceProviderLogins: () => ({}) }));
vi.mock('./ApprovePairing', () => ({ ApprovePairingDialog: () => null }));
vi.mock('./OpenPreviews', () => ({ OpenPreviews: () => null }));
vi.mock('./EnvironmentConsents', () => ({ EnvironmentConsents: () => null }));
vi.mock('./ThisDevice', () => ({ ThisDeviceCard: () => null }));
vi.mock('./HostRunner', () => ({ HostClaimCard: () => null }));
vi.mock('./DeviceRow', () => ({ DeviceColumns: () => null, DeviceRow: ({ device }: { device: Device }) => <li>{device.name}</li> }));

const { DevicesPanel } = await import('./DevicesPanel');
const { DESKTOP_DOWNLOAD_URL } = await import('./AddDevice');

const panel = () => (
  <QueryClientProvider client={new QueryClient()}>
    <DevicesPanel />
  </QueryClientProvider>
);

beforeEach(() => {
  setLocalePreference('en');
  env.core = false;
  devices = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/');
  setLocalePreference('pl');
});

describe('Settings > Devices without a device (PLQ-945)', () => {
  it('offers the desktop app and a server as the next steps; pairing with a code explains its command', () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Download the desktop app' }));
    expect(env.openExternal).toHaveBeenCalledWith(DESKTOP_DOWNLOAD_URL);
    expect(screen.getAllByRole('button', { name: 'Add server (VPS)' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Pair with a code' }));
    screen.getByText('hive5-core pair --server https://hive.example/');
  });

  it('inside the desktop app it points to pairing this computer instead of a download', () => {
    env.core = true;
    render(panel());
    expect(screen.queryByRole('button', { name: 'Download the desktop app' })).toBeNull();
    screen.getByText(/Pair this computer above/);
  });

  it('keeps the server dialog open when the new device joins the list', () => {
    const { rerender } = render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Add server (VPS)' }));
    const dialog = screen.getByRole('dialog', { name: 'add server' });
    devices = [{ id: 'd1', name: 'vps-1', ownerId: 'u1' }];
    rerender(panel());
    screen.getByText('vps-1');
    expect(screen.getByRole('dialog', { name: 'add server' })).toBe(dialog);
    expect(screen.getAllByRole('button', { name: 'Add server (VPS)' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Download the desktop app' })).toBeNull();
  });

  it('opens the server dialog from a link', () => {
    window.history.replaceState({}, '', '/settings?tab=devices&addVps=1');
    render(panel());
    screen.getByRole('dialog', { name: 'add server' });
  });
});
