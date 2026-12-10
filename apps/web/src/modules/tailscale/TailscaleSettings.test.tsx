import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { tailscaleStatusSchema, type TailscaleStatus } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const put = vi.fn();
const del = vi.fn();
const session = { org: { id: 'org-1' }, user: { id: 'u1' }, hasRole: vi.fn(() => true) };
let tailscaleCap: boolean | null = true;

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useServerCapability: (c: string) => (c === 'tailscale' ? tailscaleCap : true),
  useSession: () => session,
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a) },
  useWsEvent: vi.fn(),
  platform: { vps: { available: false } },
}));
const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));

const { TailscalePanel, tailscaleConnectBody, tailscaleFormErrors, EMPTY_TAILSCALE_FORM } = await import('./TailscaleSettings');

const CONNECTED: TailscaleStatus = {
  connected: true,
  installed: true,
  authKind: 'oauth',
  tailnet: 'example.com',
  scopes: ['devices:core:read', 'auth_keys'],
  capabilities: ['devices:read', 'auth_keys'],
  secretReadable: true,
  connectedBy: 'u1',
  connectedAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  verifiedAt: '2026-12-01T10:00:00Z',
};
const SECRET = 'tskey-client-kAbc123CNTRL-SecretPart987';

const wrap = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TailscalePanel />
    </QueryClientProvider>,
  );

beforeEach(() => {
  setLocalePreference('en');
  session.hasRole.mockReturnValue(true);
  tailscaleCap = true;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocalePreference('pl');
});

describe('Tailscale form (PLQ-534)', () => {
  it('checks the fields like the server and sends only the chosen secret', () => {
    expect(tailscaleFormErrors(EMPTY_TAILSCALE_FORM)).toEqual({ clientId: true, clientSecret: true });
    expect(tailscaleFormErrors({ ...EMPTY_TAILSCALE_FORM, kind: 'api_key', apiKey: 'tskey-client-abcdefgh', tailnet: 'bad tailnet' })).toEqual({ apiKey: true, tailnet: true });
    const form = { ...EMPTY_TAILSCALE_FORM, clientId: 'kAbc123CNTRL', clientSecret: ` ${SECRET} `, apiKey: 'tskey-api-leftover1', tailnet: '', authKeys: true };
    expect(tailscaleConnectBody(form)).toEqual({ kind: 'oauth', clientId: 'kAbc123CNTRL', clientSecret: SECRET, tailnet: '-', authKeys: true });
    expect(tailscaleConnectBody({ ...form, kind: 'api_key' })).toEqual({ kind: 'api_key', apiKey: 'tskey-api-leftover1', tailnet: '-', authKeys: true });
  });

  it('connects with an OAuth client, then shows the status without the secret', async () => {
    get.mockResolvedValue({ connected: false, installed: true });
    put.mockResolvedValue(CONNECTED);
    wrap();
    expect(await screen.findByText('Not connected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('Starts with tskey-client-')).toBeTruthy();
    expect(put).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('OAuth client ID'), { target: { value: 'kAbc123CNTRL' } });
    const secret = screen.getByLabelText('Client secret');
    expect(secret.getAttribute('type')).toBe('password');
    fireEvent.change(secret, { target: { value: SECRET } });
    fireEvent.click(screen.getByRole('switch', { name: 'Create one-time auth keys for new servers' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('/api/runners/tailscale', { kind: 'oauth', clientId: 'kAbc123CNTRL', clientSecret: SECRET, tailnet: '-', authKeys: true }, tailscaleStatusSchema),
    );

    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(screen.getByText('example.com')).toBeTruthy();
    expect(screen.getByText('create auth keys')).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it('shows the server error and keeps the form', async () => {
    get.mockResolvedValue({ connected: false, installed: true });
    put.mockRejectedValue(new Error('Tailscale refused the credentials'));
    wrap();
    fireEvent.click(await screen.findByRole('tab', { name: 'API key' }));
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'tskey-api-abcdefgh123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Tailscale refused the credentials');
    expect(put.mock.calls[0]![1]).toEqual({ kind: 'api_key', apiKey: 'tskey-api-abcdefgh123', tailnet: '-', authKeys: false });
  });

  it('disconnects after a confirmation, and asks to connect again when the secret is unreadable', async () => {
    get.mockResolvedValue({ ...CONNECTED, secretReadable: false });
    del.mockResolvedValue(undefined);
    wrap();
    expect(await screen.findByText(/cannot be opened any more/)).toBeTruthy();
    expect(screen.getAllByText('Connect again').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(screen.getByText('Disconnect Tailscale?')).toBeTruthy();
    const buttons = screen.getAllByRole('button', { name: 'Disconnect' });
    fireEvent.click(buttons.at(-1)!);
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/runners/tailscale'));
    expect(await screen.findByText('Not connected')).toBeTruthy();
  });

  it('until Tailscale is installed from the Marketplace it only links there (PLQ-637)', async () => {
    get.mockResolvedValue({ connected: false, installed: false });
    wrap();
    expect(await screen.findByText(/Tailscale is not installed in this organization/)).toBeTruthy();
    expect(screen.getByText('Not installed')).toBeTruthy();
    expect(screen.queryByLabelText('OAuth client ID')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Marketplace' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/marketplace/item/$kind/$slug', params: { kind: 'app', slug: 'tailscale' } });
  });

  it('members and old servers get an explanation, not a form', async () => {
    session.hasRole.mockReturnValue(false);
    wrap();
    expect(screen.getByText('Only an org admin can connect Tailscale.')).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
    cleanup();
    session.hasRole.mockReturnValue(true);
    tailscaleCap = false;
    wrap();
    expect(screen.getByText(/does not support the Tailscale integration/)).toBeTruthy();
  });
});
