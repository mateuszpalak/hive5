import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const post = vi.fn();
const session = { org: { id: 'org-1' }, user: { id: 'u1', email: 'ola@example.com' }, hasRole: vi.fn(() => true) };

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => session,
  useWsEvent: vi.fn(),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
  platform: { kind: 'web', serverUrl: () => 'https://hive.example.com' },
}));

const { ApprovePairingDialog } = await import('./ApprovePairing');

const pairing = {
  id: 'p1',
  userCode: 'KQ7M-4XPD',
  name: 'vps-1',
  os: 'Linux',
  runnerVersion: '0.9.0',
  status: 'pending',
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  createdAt: new Date().toISOString(),
  requesterIp: '203.0.113.7',
  requesterAgent: 'hive5-core/0.9.0',
  deviceId: null,
};

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  setLocalePreference('en');
  get.mockReset().mockImplementation(async (path: string) => {
    if (path === '/api/runners/pairings/KQ7M-4XPD') return { pairing };
    throw new Error(`unexpected GET ${path}`);
  });
  post.mockReset().mockResolvedValue({ device: { id: 'dev-1', name: 'vps-1' } });
});
afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('approving a device-code pairing (PLQ-586)', () => {
  it('shows what asks (name, system, address) and wants the code from the machine when it came in a link', async () => {
    const onApproved = vi.fn();
    wrap(<ApprovePairingDialog code="KQ7M-4XPD" requireRetype onClose={() => {}} onApproved={onApproved} />);
    const details = await screen.findByTestId('pairing-details');
    expect(details.textContent).toContain('vps-1');
    expect(details.textContent).toContain('Linux, hive5-core 0.9.0');
    expect(details.textContent).toContain('203.0.113.7');
    expect(details.textContent).toContain('hive5-core/0.9.0');
    expect(screen.getByText('Check before approving')).toBeTruthy();
    // the code is not shown; approving needs the one the machine prints
    expect(screen.queryByText('KQ7M-4XPD')).toBeNull();
    const approve = screen.getByRole('button', { name: 'Pair with my account' }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Retype the code shown on the device'), { target: { value: 'kq7m4xpe' } });
    expect(approve.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Retype the code shown on the device'), { target: { value: 'kq7m4xpd' } });
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    // the device becomes the approver's own, but not their "My device" target unless they tick it:
    // someone could have talked them into typing this code (PLQ-580)
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/runners/pairings/approve', { userCode: 'KQ7M-4XPD', useAsMyDevice: false }));
    await waitFor(() => expect(onApproved).toHaveBeenCalledWith({ id: 'dev-1', name: 'vps-1' }));
  });

  it('inside a flow the person started for their own machine, it is their "My device" too', async () => {
    wrap(<ApprovePairingDialog code="KQ7M-4XPD" requireRetype={false} ownMachine onClose={() => {}} />);
    expect(await screen.findByText('KQ7M-4XPD')).toBeTruthy();
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Pair with my account' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/runners/pairings/approve', { userCode: 'KQ7M-4XPD', useAsMyDevice: true }));
  });

  it('rejecting denies the request', async () => {
    wrap(<ApprovePairingDialog code="KQ7M-4XPD" requireRetype={false} onClose={() => {}} />);
    expect(await screen.findByText('KQ7M-4XPD')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/runners/pairings/deny', { userCode: 'KQ7M-4XPD' }));
  });
});
