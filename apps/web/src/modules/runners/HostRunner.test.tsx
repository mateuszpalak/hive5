import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProviderDeviceLogin, RunnerInstallCommandResponse, RunnerPairingTokenInfo } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const post = vi.fn();
const navigate = vi.fn();
const session = { org: { id: 'org-1' }, user: { id: 'u1' }, hasRole: vi.fn(() => true) };

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useServerCapability: () => true,
  useSession: () => session,
  useWsEvent: vi.fn(),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
  platform: { kind: 'web', serverUrl: () => 'https://hive.example.com' },
}));

const { HostRunnerSteps, hostRunnerCommand } = await import('./HostRunner');

const TOKEN = 'hive_rpt_AbCdEf0123456789xyz';
let n = 0;
const minted = (expiresInMs = 15 * 60_000): RunnerInstallCommandResponse => {
  n += 1;
  return {
    command: `curl -fsSL https://hive5.run/runner.sh | sudo HIVE5_PAIRING_TOKEN=${TOKEN}${n} sh -s -- --server https://hive.example.com`,
    args: { serverUrl: 'https://hive.example.com', pairingToken: `${TOKEN}${n}` },
    scriptUrl: 'https://hive5.run/runner.sh',
    pairingToken: { id: `tok-${n}`, useAsMyDevice: true, status: 'active', deviceId: null, expiresAt: new Date(Date.now() + expiresInMs).toISOString() } as RunnerPairingTokenInfo,
    tailscaleAuthKey: null,
  };
};

let token: Partial<RunnerPairingTokenInfo> | null = null;
let device: { online: boolean } | null = null;
let login: Partial<ProviderDeviceLogin> | null = null;

function routes(path: string): unknown {
  if (path === '/api/runners/devices') return { devices: device ? [{ id: 'dev-1', name: 'minipc', os: 'linux', ownerId: 'u1', sharedWith: [], ...device }] : [] };
  if (path === '/api/runners/pairing-tokens') return { tokens: token ? [{ id: `tok-${n}`, deviceId: null, status: 'active', ...token }] : [] };
  if (path === '/api/agents/providers/claude/status')
    return {
      status: {
        provider: 'claude',
        connected: false,
        checkedAt: '',
        source: 'devices',
        devices: login ? [{ deviceId: 'dev-1', name: 'minipc', online: true, loggedIn: null, checkedAt: null, ...login }] : [],
      },
    };
  throw new Error(`unexpected GET ${path}`);
}

const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{<HostRunnerSteps />}</QueryClientProvider>);

beforeEach(() => {
  setLocalePreference('en');
  n = 0;
  token = null;
  device = null;
  login = null;
  get.mockReset().mockImplementation(async (path: string) => routes(path));
  post.mockReset().mockImplementation(async () => minted());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLocalePreference('pl');
});

describe('This host as a runner (PLQ-580, D60 h3)', () => {
  it('the command carries no token: it asks for it and pipes it to --token-stdin', () => {
    const cmd = hostRunnerCommand(minted());
    expect(cmd).toBe(
      "curl -fsSL https://hive5.run/runner.sh -o runner.sh && printf 'Pairing token: ' && read -r HIVE5_TOKEN && printf '%s\\n' \"$HIVE5_TOKEN\" | sudo sh runner.sh --token-stdin --server https://hive.example.com --install-deps; unset HIVE5_TOKEN",
    );
    expect(cmd).not.toContain(TOKEN);
  });

  it("mints a one-time token as the admin's own device and shows the command and the token apart", async () => {
    wrap();
    expect(await screen.findByTestId('host-runner-command')).toBeTruthy();
    expect(post).toHaveBeenCalledWith('/api/runners/install-command', { useAsMyDevice: true });
    expect(screen.getByTestId('host-runner-command').textContent).not.toContain(TOKEN);
    expect(screen.getByTestId('host-runner-token').textContent).toBe(`${TOKEN}1`);
    expect(screen.getByText('Waiting for the host to connect…')).toBeTruthy();
  });

  it('an expired or used token offers a new command', async () => {
    token = { status: 'used', deviceId: null };
    wrap();
    expect(await screen.findByText('This token was already used.')).toBeTruthy();
    expect(screen.queryByTestId('host-runner-token')).toBeNull();
    token = null;
    fireEvent.click(screen.getByRole('button', { name: 'New command' }));
    await waitFor(() => expect(screen.getByTestId('host-runner-token').textContent).toBe(`${TOKEN}2`));
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('a token that runs out on the screen turns into "expired" without the server saying so', async () => {
    post.mockImplementation(async () => minted(1_000));
    wrap();
    expect(await screen.findByTestId('host-runner-token')).toBeTruthy();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1_700));
    });
    expect(screen.getByText('This token expired before the host used it.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New command' })).toBeTruthy();
  });

  it('a failed mint says why and tries again', async () => {
    post.mockRejectedValueOnce(new Error('Only org admins can do this'));
    wrap();
    expect(await screen.findByText('Could not create a pairing token: Only org admins can do this')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('host-runner-token')).toBeTruthy();
  });

  it('after the host connects: the provider login step, until the device reports it', async () => {
    token = { status: 'used', deviceId: 'dev-1' };
    device = { online: true };
    login = { loggedIn: false };
    wrap();
    expect(await screen.findByTestId('host-runner-connected')).toBeTruthy();
    expect(screen.getByText('minipc')).toBeTruthy();
    expect(screen.getByText('sudo -iu hive5 claude')).toBeTruthy();
    expect(await screen.findByText('Not signed in yet')).toBeTruthy();
    expect(screen.getByText('sudo systemctl restart hive5-runner')).toBeTruthy();
    // the device reports the login (device.providers): the screen polls and says so
    login = { loggedIn: true, account: { email: 'ola@example.com' } };
    await waitFor(() => expect(screen.getByText('Signed in to Claude: ola@example.com')).toBeTruthy(), { timeout: 7_000 });
    expect(screen.getByText('This host runs your agents now.')).toBeTruthy();
  }, 10_000);

  it('paired but not online yet: waits for it by name', async () => {
    token = { status: 'used', deviceId: 'dev-1' };
    device = { online: false };
    wrap();
    expect(await screen.findByText('Paired as minipc. Waiting for it to come online…')).toBeTruthy();
  });
});
