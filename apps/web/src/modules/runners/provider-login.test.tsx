import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocalePreference } from '@/lib/i18n';
import { deviceProviderLoginCancelResponseSchema, deviceProviderLoginStartResponseSchema, okResponseSchema } from '@hive/contracts';

const post = vi.fn();
const del = vi.fn();
const openExternal = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ org: { id: 'org-1' }, user: { id: 'u1' } }),
  api: { get: vi.fn(), post: (...a: unknown[]) => post(...a), delete: (...a: unknown[]) => del(...a) },
  platform: { kind: 'web', openExternal: (url: string) => openExternal(url) },
}));

const { DeviceClaudeLogin, DeviceLoginRow } = await import('./ProviderLogin');

const URL_OK = 'https://claude.ai/oauth/authorize?code=true&state=s';
const device = { id: 'dev-1', name: 'minipc', online: true, providerLogin: true as boolean | null };

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  const r = render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
  return { ...r, invalidate, rerender: (next: React.ReactNode) => r.rerender(<QueryClientProvider client={qc}>{next}</QueryClientProvider>) };
}

beforeEach(() => {
  setLocalePreference('en');
  post.mockReset();
  del.mockReset().mockResolvedValue({ cancelled: true });
  openExternal.mockReset();
});
afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('Log in to Claude on a remote device (PLQ-589)', () => {
  it('opens the Claude page from the device and passes back the pasted code', async () => {
    post.mockImplementation(async (path: string) => (path.endsWith('/provider-login') ? { loginId: 'l1', provider: 'claude', url: URL_OK, expiresAt: '2030-01-01T10:00:00.000Z' } : { ok: true }));
    const { invalidate } = wrap(<DeviceClaudeLogin device={device} />);
    fireEvent.click(screen.getByRole('button', { name: 'Log in to Claude' }));
    expect(post).toHaveBeenCalledWith('/api/runners/devices/dev-1/provider-login', { provider: 'claude' }, deviceProviderLoginStartResponseSchema);
    fireEvent.click(await screen.findByRole('button', { name: 'Open claude.ai' }));
    expect(openExternal).toHaveBeenCalledWith(URL_OK);
    expect(document.body.textContent).not.toContain(URL_OK);
    const finish = screen.getByRole('button', { name: 'Finish' }) as HTMLButtonElement;
    expect(finish.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('device-claude-login-code'), { target: { value: '  abc#def \n' } });
    fireEvent.click(finish);
    expect(post).toHaveBeenLastCalledWith('/api/runners/devices/dev-1/provider-login/l1/complete', { code: 'abc#def' }, okResponseSchema);
    expect(await screen.findByText('Signed in to Claude on minipc.')).toBeTruthy();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['agents', 'provider-status'] });
    expect(del).not.toHaveBeenCalled();
  });

  it('says why it failed and starts again', async () => {
    post.mockImplementation(async (path: string) => {
      if (path.endsWith('/complete')) throw new Error('Claude rejected the code; it may have expired. Start the login again.');
      return { loginId: 'l1', provider: 'claude', url: URL_OK, expiresAt: '2030-01-01T10:00:00.000Z' };
    });
    wrap(<DeviceClaudeLogin device={device} />);
    fireEvent.click(screen.getByRole('button', { name: 'Log in to Claude' }));
    fireEvent.change(await screen.findByTestId('device-claude-login-code'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Claude rejected the code');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
  });

  it('cancel stops the login on the device; leaving the page too', async () => {
    post.mockResolvedValue({ loginId: 'l1', provider: 'claude', url: URL_OK, expiresAt: '2030-01-01T10:00:00.000Z' });
    const { unmount } = wrap(<DeviceClaudeLogin device={device} />);
    fireEvent.click(screen.getByRole('button', { name: 'Log in to Claude' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(del).toHaveBeenCalledWith('/api/runners/devices/dev-1/provider-login/l1', deviceProviderLoginCancelResponseSchema, {});
    expect(screen.getByRole('button', { name: 'Log in to Claude' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Log in to Claude' }));
    await screen.findByRole('button', { name: 'Open claude.ai' });
    unmount();
    expect(del).toHaveBeenLastCalledWith('/api/runners/devices/dev-1/provider-login/l1', deviceProviderLoginCancelResponseSchema, { keepalive: true });
  });

  it('never offers a link to another site', async () => {
    post.mockResolvedValue({ loginId: 'l1', provider: 'claude', url: 'https://evil.example/claude.ai', expiresAt: '2030-01-01T10:00:00.000Z' });
    wrap(<DeviceClaudeLogin device={device} />);
    fireEvent.click(screen.getByRole('button', { name: 'Log in to Claude' }));
    expect((await screen.findByRole('alert')).textContent).toContain('not a Claude page');
    expect(screen.queryByRole('button', { name: 'Open claude.ai' })).toBeNull();
    expect(del).toHaveBeenCalled();
  });

  it('an older device says "update", an offline one is not offered, an older server shows nothing', () => {
    const { rerender } = wrap(<DeviceClaudeLogin device={{ ...device, providerLogin: false }} />);
    expect(screen.getByText('Update Hive5 Core on this device to log in to Claude from here.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<DeviceClaudeLogin device={{ ...device, online: false, providerLogin: null }} />);
    expect(screen.getByText(/The device is offline/)).toBeTruthy();
    rerender(<DeviceLoginRow device={{ id: 'dev-1', name: 'x', online: true }} login={undefined} />);
    expect(screen.queryByTestId('device-login-row')).toBeNull();
  });

  it('the device row shows the reported login and offers to log in again', () => {
    wrap(<DeviceLoginRow device={device} login={{ deviceId: 'dev-1', name: 'minipc', online: true, loggedIn: true, account: { email: 'ola@example.com' }, checkedAt: null }} />);
    expect(screen.getByText('Signed in to Claude: ola@example.com')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Log in again' })).toBeTruthy();
  });
});
