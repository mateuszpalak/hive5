import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HostRunnerInfo, ProviderDeviceLogin, RunnerInstallCommandResponse, RunnerPairingTokenInfo } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import type { VpsInstallEvent, VpsProbe } from '@/shell';

const get = vi.fn();
const post = vi.fn();
const navigate = vi.fn();
const session = { org: { id: 'org-1' }, user: { id: 'u1' }, hasRole: vi.fn(() => true) };
// platform.vps faked: the SSH calls of the desktop path (PLQ-584)
const vps = {
  available: false,
  probe: vi.fn(),
  trustHost: vi.fn(),
  installRunner: vi.fn(),
  cancelInstall: vi.fn(),
  onInstallEvent: vi.fn(),
};
let serverUrl = 'https://hive.example.com';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@/shell', async () => {
  const platform = await vi.importActual<typeof import('@/platform')>('@/platform');
  return {
    ...(await vi.importActual<object>('@/lib/i18n')),
    commandErrorMessage: platform.commandErrorMessage,
    vpsErrorCode: platform.vpsErrorCode,
    vpsHostSchema: platform.vpsHostSchema,
    useServerCapability: () => true,
    useSession: () => session,
    useWsEvent: vi.fn(),
    api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), delete: async () => ({ cancelled: true }) },
    platform: { kind: 'web', serverUrl: () => serverUrl, vps },
  };
});

const { PlatformCommandError } = await import('@/platform');
const { HostRunnerSteps, hostPairCommand, hostRunnerCommand } = await import('./HostRunner');
const { sshHostFromServerUrl } = await import('./ssh-install');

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
let device: { online: boolean; providerLogin?: boolean | null } | null = null;
let login: Partial<ProviderDeviceLogin> | null = null;
let host: HostRunnerInfo | null = null;
const hostInfo = (over: Partial<HostRunnerInfo> = {}): HostRunnerInfo => ({
  state: 'unclaimed',
  online: true,
  name: 'minipc',
  os: 'Linux',
  runnerVersion: '0.3.0',
  lastSeenAt: new Date().toISOString(),
  canClaim: true,
  claimedBy: null,
  claimedAt: null,
  deviceId: null,
  ...over,
});

function routes(path: string): unknown {
  if (path === '/api/runners/host') {
    if (!host) throw new Error('404');
    return host;
  }
  if (path === '/api/runners/pairings/KQ7M-4XPD')
    return {
      pairing: {
        id: 'p1',
        userCode: 'KQ7M-4XPD',
        name: 'minipc',
        os: 'Linux',
        runnerVersion: '0.3.0',
        status: 'pending',
        expiresAt: '',
        createdAt: null,
        requesterIp: '203.0.113.7',
        requesterAgent: null,
        deviceId: null,
      },
    };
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

// PLQ-590: the card first asks whether the installer left a host runner to claim
const wrap = async (desktop = false) => {
  const r = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{<HostRunnerSteps desktop={desktop} />}</QueryClientProvider>);
  await waitFor(() => expect(screen.queryByText('Checking this host…')).toBeNull());
  return r;
};
/** PLQ-586: the token variant is an explicit choice */
const wrapToken = async () => {
  await wrap();
  fireEvent.click(await screen.findByRole('button', { name: 'Use a one-time token instead' }));
};

beforeEach(() => {
  setLocalePreference('en');
  n = 0;
  token = null;
  device = null;
  login = null;
  host = null;
  get.mockReset().mockImplementation(async (path: string) => routes(path));
  post.mockReset().mockImplementation(async () => minted());
  serverUrl = 'https://hive.example.com';
  for (const f of [vps.probe, vps.trustHost, vps.installRunner, vps.cancelInstall, vps.onInstallEvent]) f.mockReset();
  vps.onInstallEvent.mockResolvedValue(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLocalePreference('pl');
});

describe('This host as a runner (PLQ-580, D60 h3)', () => {
  it('PLQ-586: first shows a command without any secret and mints no token', async () => {
    await wrap();
    const cmd = await screen.findByTestId('pair-command');
    expect(cmd.textContent).toBe('curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server https://hive.example.com --install-deps');
    expect(hostPairCommand('https://hive.example.com')).toBe(cmd.textContent);
    expect(cmd.textContent).not.toMatch(/hive_rpt_|token/i);
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByText('Waiting for you to approve the machine…')).toBeTruthy();
  });

  it('PLQ-586: the code typed into the card is approved as the admin\'s own "My device"', async () => {
    await wrap();
    fireEvent.change(await screen.findByLabelText('Code shown on the machine'), { target: { value: 'kq7m4xpd' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check the request' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pair with my account' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/runners/pairings/approve', { userCode: 'KQ7M-4XPD', useAsMyDevice: true }));
  });

  it('PLQ-586: a device approved by code continues with the provider login', async () => {
    await wrap();
    expect(await screen.findByTestId('pair-command')).toBeTruthy();
    // the person approves the link in another tab; the device list shows the new, online device
    device = { online: true };
    login = { loggedIn: false };
    expect(await screen.findByTestId('host-runner-connected', {}, { timeout: 7_000 })).toBeTruthy();
    expect(screen.getByText('minipc')).toBeTruthy();
  }, 10_000);

  it('the command carries no token: it asks for it and pipes it to --token-stdin', () => {
    const cmd = hostRunnerCommand(minted());
    expect(cmd).toBe(
      "curl -fsSL https://hive5.run/runner.sh -o runner.sh && printf 'Pairing token: ' && read -r HIVE5_TOKEN && printf '%s\\n' \"$HIVE5_TOKEN\" | sudo sh runner.sh --token-stdin --server https://hive.example.com --install-deps; unset HIVE5_TOKEN",
    );
    expect(cmd).not.toContain(TOKEN);
  });

  it("mints a one-time token as the admin's own device and shows the command and the token apart", async () => {
    await wrapToken();
    expect(await screen.findByTestId('host-runner-command')).toBeTruthy();
    expect(post).toHaveBeenCalledWith('/api/runners/install-command', { useAsMyDevice: true });
    expect(screen.getByTestId('host-runner-command').textContent).not.toContain(TOKEN);
    expect(screen.getByTestId('host-runner-token').textContent).toBe(`${TOKEN}1`);
    expect(screen.getByText('Waiting for the host to connect…')).toBeTruthy();
  });

  it('an expired or used token offers a new command', async () => {
    token = { status: 'used', deviceId: null };
    await wrapToken();
    expect(await screen.findByText('This token was already used.')).toBeTruthy();
    expect(screen.queryByTestId('host-runner-token')).toBeNull();
    token = null;
    fireEvent.click(screen.getByRole('button', { name: 'New command' }));
    await waitFor(() => expect(screen.getByTestId('host-runner-token').textContent).toBe(`${TOKEN}2`));
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('a token that runs out on the screen turns into "expired" without the server saying so', async () => {
    post.mockImplementation(async () => minted(1_000));
    await wrapToken();
    expect(await screen.findByTestId('host-runner-token')).toBeTruthy();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1_700));
    });
    expect(screen.getByText('This token expired before the host used it.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New command' })).toBeTruthy();
  });

  it('a failed mint says why and tries again', async () => {
    post.mockRejectedValueOnce(new Error('Only org admins can do this'));
    await wrapToken();
    expect(await screen.findByText('Could not create a pairing token: Only org admins can do this')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('host-runner-token')).toBeTruthy();
  });

  it('after the host connects: the provider login step, until the device reports it', async () => {
    token = { status: 'used', deviceId: 'dev-1' };
    device = { online: true };
    login = { loggedIn: false };
    await wrapToken();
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

  it('a host with the provider-login feature is logged in to Claude from here; one without it says "update" (PLQ-589)', async () => {
    token = { status: 'used', deviceId: 'dev-1' };
    device = { online: true, providerLogin: true };
    login = { loggedIn: false };
    post.mockImplementation(async (path: string) =>
      path === '/api/runners/devices/dev-1/provider-login' ? { loginId: 'l1', provider: 'claude', url: 'https://claude.ai/oauth/authorize?x', expiresAt: '2030-01-01T10:00:00.000Z' } : minted(),
    );
    await wrapToken();
    fireEvent.click(await screen.findByRole('button', { name: 'Log in to Claude' }));
    expect(await screen.findByRole('button', { name: 'Open claude.ai' })).toBeTruthy();
    expect(post).toHaveBeenCalledWith('/api/runners/devices/dev-1/provider-login', { provider: 'claude' });
    // the terminal stays as a fallback; no "restart the runner" (the device reports the login at once)
    expect(screen.getByText('sudo -iu hive5 claude')).toBeTruthy();
    expect(screen.queryByText('sudo systemctl restart hive5-runner')).toBeNull();
    cleanup();
    device = { online: true, providerLogin: false };
    await wrapToken();
    expect(await screen.findByText('Update needed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log in to Claude' })).toBeNull();
    expect(screen.getByText('sudo -iu hive5 claude')).toBeTruthy();
  });

  it('paired but not online yet: waits for it by name', async () => {
    token = { status: 'used', deviceId: 'dev-1' };
    device = { online: false };
    await wrapToken();
    expect(await screen.findByText('Paired as minipc. Waiting for it to come online…')).toBeTruthy();
  });
});

const FP = `SHA256:${'A'.repeat(43)}`;
const probe = (over: Partial<VpsProbe> = {}): VpsProbe => ({
  target: 'hive.example.com',
  hostPattern: 'hive.example.com',
  keys: [{ keyType: 'ssh-ed25519', fingerprint: FP }],
  trusted: false,
  trustedByUserFile: false,
  keyChanged: false,
  login: { state: 'notChecked' },
  ...over,
});

describe('This host as a runner over SSH on the desktop (PLQ-584, D64 b1)', () => {
  it('the SSH address comes from the server address, without the web port; none for a loopback server', () => {
    expect(sshHostFromServerUrl('https://hive.example.com')).toBe('hive.example.com');
    expect(sshHostFromServerUrl('http://100.101.1.2:3560/base')).toBe('100.101.1.2');
    expect(sshHostFromServerUrl('http://[fd7a:115c:a1e0::5]:3560')).toBe('[fd7a:115c:a1e0::5]');
    for (const u of ['http://localhost:3560', 'http://127.0.0.1:3560', 'http://[::1]:3560', 'http://app.localhost', '', null, 'not a url']) expect(sshHostFromServerUrl(u)).toBe('');
  });

  it('confirms the host key, installs over SSH with --install-deps and the token never on screen, then waits for the host', async () => {
    let emit: (e: VpsInstallEvent) => void = () => {};
    vps.onInstallEvent.mockImplementation(async (h: (e: VpsInstallEvent) => void) => {
      emit = h;
      return () => {};
    });
    let finish: () => void = () => {};
    vps.installRunner.mockImplementation(() => new Promise((resolve) => (finish = () => resolve({ installId: 'x', tail: [] }))));
    vps.probe.mockResolvedValueOnce(probe()).mockResolvedValueOnce(probe({ trusted: true, login: { state: 'ok' } }));
    vps.trustHost.mockResolvedValue({ keyType: 'ssh-ed25519', fingerprint: FP });
    await wrap(true);
    const input = screen.getByTestId<HTMLInputElement>('host-runner-ssh-host');
    expect(input.value).toBe('hive.example.com');
    expect(post).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'root@hive.example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Install over SSH' }));
    // never trusted automatically: the person picks the fingerprint
    fireEvent.click(await screen.findByRole('button', { name: 'It matches, trust it' }));
    await waitFor(() => expect(vps.installRunner).toHaveBeenCalled());
    expect(vps.probe).toHaveBeenCalledWith('root@hive.example.com');
    expect(vps.trustHost).toHaveBeenCalledWith('root@hive.example.com', FP);
    expect(post).toHaveBeenCalledWith('/api/runners/install-command', { useAsMyDevice: true });
    const [host, installId, args] = vps.installRunner.mock.calls[0] as [string, string, unknown];
    expect(host).toBe('root@hive.example.com');
    expect(args).toEqual({ serverUrl: 'https://hive.example.com', pairingToken: `${TOKEN}1`, installDeps: true });
    act(() => {
      emit({ type: 'step', installId, step: 'download' });
      emit({ type: 'line', installId, stream: 'stdout', text: 'Hive5: downloading hive5-core' });
    });
    expect(screen.getByText('Hive5: downloading hive5-core')).toBeTruthy();
    expect(document.querySelector('[data-step="download"]')?.getAttribute('data-state')).toBe('current');
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(screen.queryByTestId('host-runner-command')).toBeNull();
    await act(async () => finish());
    expect(await screen.findByText('Installed. Waiting for the host to connect…')).toBeTruthy();
    // the token paired the host: the provider login comes next
    token = { status: 'used', deviceId: 'dev-1' };
    device = { online: true };
    expect(await screen.findByTestId('host-runner-connected', {}, { timeout: 7_000 })).toBeTruthy();
    expect(document.body.textContent).not.toContain(TOKEN);
  }, 10_000);

  it('sudo with a password (no sudo passwords, D64 e1): the reason and the copy-paste command with the same unused token', async () => {
    vps.probe.mockResolvedValue(probe({ trusted: true, login: { state: 'ok' } }));
    vps.installRunner.mockRejectedValue(new PlatformCommandError({ kind: 'Vps', code: 'sudoPasswordRequired', message: 'sudo: a password is required' }));
    await wrap(true);
    fireEvent.click(screen.getByRole('button', { name: 'Install over SSH' }));
    expect(await screen.findByText('The runner was not installed')).toBeTruthy();
    expect(screen.getByText('sudo on the server needs a password. Run the install command on the server yourself')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show the command' }));
    expect(await screen.findByTestId('host-runner-command')).toBeTruthy();
    expect(screen.getByTestId('host-runner-token').textContent).toBe(`${TOKEN}1`);
    expect(post).toHaveBeenCalledTimes(1);
    // and back to SSH
    fireEvent.click(screen.getByRole('button', { name: 'Install over SSH instead' }));
    expect(screen.getByTestId('host-runner-ssh-host')).toBeTruthy();
  });

  it('hive5.run does not serve the installer yet (PLQ-579): a clear error, nothing installed, the token unused', async () => {
    vps.probe.mockResolvedValue(probe({ trusted: true, login: { state: 'ok' } }));
    vps.installRunner.mockRejectedValue(new PlatformCommandError({ kind: 'Vps', code: 'installerUnavailable', message: 'curl: (22) The requested URL returned error: 404' }));
    await wrap(true);
    fireEvent.click(screen.getByRole('button', { name: 'Install over SSH' }));
    expect(await screen.findByText(/could not download the runner installer or hive5-core from hive5.run: it is not published there yet/)).toBeTruthy();
    expect(screen.getByText(/returned error: 404/)).toBeTruthy();
    expect(screen.getByText(/The install command downloads the same files/)).toBeTruthy();
    expect(screen.queryByText('You can run the install command on the server yourself.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the command' }));
    expect((await screen.findByTestId('host-runner-token')).textContent).toBe(`${TOKEN}1`);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a refused SSH login is explained before anything is minted', async () => {
    vps.probe.mockResolvedValue(probe({ trusted: true, login: { state: 'failed', code: 'authFailed', message: 'Permission denied (publickey)' } }));
    await wrap(true);
    fireEvent.click(screen.getByRole('button', { name: 'Install over SSH' }));
    expect(await screen.findByText(/SSH key login was refused/)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
    expect(vps.installRunner).not.toHaveBeenCalled();
  });

  it('a loopback server leaves the address empty and an invalid one is refused', async () => {
    serverUrl = 'http://localhost:3560';
    await wrap(true);
    const input = screen.getByTestId<HTMLInputElement>('host-runner-ssh-host');
    expect(input.value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Install over SSH' }));
    expect(screen.getByText('Enter the host as host, user@host or user@host:port')).toBeTruthy();
    expect(vps.probe).not.toHaveBeenCalled();
  });

  it('PLQ-588: the SSH host the VPS wizard installed the server on comes first', async () => {
    serverUrl = 'https://hive.example-a.ts.net';
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{<HostRunnerSteps desktop sshHost="root@203.0.113.10" />}</QueryClientProvider>);
    expect((await screen.findByTestId<HTMLInputElement>('host-runner-ssh-host')).value).toBe('root@203.0.113.10');
  });

  it('"Show the command instead" shows the command without a secret (PLQ-586); the token stays one click away', async () => {
    await wrap(true);
    fireEvent.click(screen.getByRole('button', { name: 'Show the command instead' }));
    expect((await screen.findByTestId('pair-command')).textContent).toBe('curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server https://hive.example.com --install-deps');
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Use a one-time token instead' }));
    expect(await screen.findByTestId('host-runner-command')).toBeTruthy();
    expect(post).toHaveBeenCalledWith('/api/runners/install-command', { useAsMyDevice: true });
    expect(vps.probe).not.toHaveBeenCalled();
    // and back to the SSH install
    fireEvent.click(screen.getByRole('button', { name: 'Use the command without a secret' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Install over SSH instead' }));
    expect(await screen.findByTestId('host-runner-ssh-host')).toBeTruthy();
  });
});

describe('the host runner the installer set up (PLQ-590, D64 2b)', () => {
  it('the first admin sees "Run my agents on this host" instead of the install paths, and no token is minted', async () => {
    host = hostInfo();
    await wrap();
    expect(screen.getByTestId('host-runner-claim')).toBeTruthy();
    expect(screen.getByText('minipc')).toBeTruthy();
    expect(screen.queryByTestId('host-runner-command')).toBeNull();
    expect(post).not.toHaveBeenCalled();
    post.mockImplementation(async (path: string) => {
      expect(path).toBe('/api/runners/host/claim');
      return hostInfo({ state: 'connecting', claimedBy: 'u1' });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run my agents on this host' }));
    expect(await screen.findByText('Claimed. The host pairs as your device within a few seconds…')).toBeTruthy();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('once paired and online it goes on with the provider login', async () => {
    host = hostInfo({ state: 'claimed', online: false, claimedBy: 'u1', deviceId: 'dev-1' });
    device = { online: true, providerLogin: true };
    await wrap();
    expect(await screen.findByTestId('host-runner-connected')).toBeTruthy();
    // PLQ-589: the claimed host gets the same remote Claude login as the other host paths
    post.mockImplementation(async (path: string) => {
      expect(path).toBe('/api/runners/devices/dev-1/provider-login');
      return { loginId: 'l1', provider: 'claude', url: 'https://claude.ai/oauth/authorize?x', expiresAt: '2030-01-01T10:00:00.000Z' };
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Log in to Claude' }));
    expect(await screen.findByRole('button', { name: 'Open claude.ai' })).toBeTruthy();
  });

  it('remove asks first, then falls back to the install paths', async () => {
    host = hostInfo();
    await wrap(true);
    post.mockImplementation(async (path: string) => {
      expect(path).toBe('/api/runners/host/remove');
      return hostInfo({ state: 'removed', online: false });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove the host runner' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Remove the runner on this host?');
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove the host runner' }));
    expect(await screen.findByTestId('host-runner-ssh-host')).toBeTruthy();
    expect(screen.queryByTestId('host-runner-claim')).toBeNull();
  });

  it('PLQ-588: after the VPS wizard the claim comes first; "Install another way" has the wizard\'s SSH host', async () => {
    host = hostInfo();
    serverUrl = 'https://hive.example-a.ts.net';
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{<HostRunnerSteps desktop sshHost="root@203.0.113.10" />}</QueryClientProvider>);
    expect(await screen.findByTestId('host-runner-claim')).toBeTruthy();
    expect(screen.queryByTestId('host-runner-ssh-host')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Install another way' }));
    expect(screen.getByTestId<HTMLInputElement>('host-runner-ssh-host').value).toBe('root@203.0.113.10');
  });

  it('"Install another way" shows the usual paths', async () => {
    host = hostInfo();
    await wrap(true);
    fireEvent.click(screen.getByRole('button', { name: 'Install another way' }));
    expect(screen.getByTestId('host-runner-ssh-host')).toBeTruthy();
  });

  it('another admin gets the install paths and a note; a runner that is not connected is not offered', async () => {
    host = hostInfo({ canClaim: false });
    await wrap(true);
    expect(screen.queryByTestId('host-runner-claim')).toBeNull();
    expect(screen.getByText(/Only the server's first admin can claim it/)).toBeTruthy();
    cleanup();
    host = hostInfo({ online: false });
    await wrap(true);
    expect(screen.queryByTestId('host-runner-claim')).toBeNull();
    expect(screen.queryByText(/Only the server's first admin/)).toBeNull();
  });
});
