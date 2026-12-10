import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { runnerInstallCommandResponseSchema, tailscaleDevicesResponseSchema, tailscaleStatusSchema, type RunnerInstallCommandResponse, type TailscaleStatus } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import type { VpsInstallEvent, VpsProbe } from '@/shell';

const get = vi.fn();
const post = vi.fn();
const vps = {
  available: true,
  tailscaleStatus: vi.fn(),
  probe: vi.fn(),
  trustHost: vi.fn(),
  installRunner: vi.fn(),
  cancelInstall: vi.fn(),
  onInstallEvent: vi.fn(),
};
const session = { org: { id: 'org-1' }, user: { id: 'u1' }, hasRole: vi.fn(() => true) };
const caps: Record<string, boolean | null> = { 'runner-install-command': true, tailscale: true };
const modulesOff = new Set<string>();

vi.mock('@/shell', async () => {
  const platform = await vi.importActual<typeof import('@/platform')>('@/platform');
  return {
    ...(await vi.importActual<object>('@/lib/i18n')),
    commandErrorMessage: platform.commandErrorMessage,
    vpsErrorCode: platform.vpsErrorCode,
    vpsHostSchema: platform.vpsHostSchema,
    useServerCapability: (c: string) => caps[c] ?? null,
    useSession: () => session,
    useModuleEnabled: (id: string) => !modulesOff.has(id),
    useWsEvent: vi.fn(),
    api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
    platform: { kind: 'desktop', serverUrl: () => 'https://hive.example.com', vps },
  };
});

const { PlatformCommandError } = await import('@/platform');
const { AddVpsButton, AddVpsDialog } = await import('./AddVpsDialog');

const FP = `SHA256:${'A'.repeat(43)}`;
const TOKEN = 'hive_rpt_AbCdEf0123456789xyz';
const probe = (over: Partial<VpsProbe> = {}): VpsProbe => ({
  target: 'root@vps-1.example.com',
  hostPattern: 'vps-1.example.com',
  keys: [{ keyType: 'ssh-ed25519', fingerprint: FP }],
  trusted: false,
  trustedByUserFile: false,
  keyChanged: false,
  login: { state: 'notChecked' },
  ...over,
});
const minted = (authKey = false): RunnerInstallCommandResponse => ({
  command: `curl -fsSL https://hive5.run/runner.sh | sudo HIVE5_PAIRING_TOKEN=${TOKEN} sh -s -- --server https://hive.example.com`,
  args: { serverUrl: 'https://hive.example.com', pairingToken: TOKEN, ...(authKey ? { tailscaleAuthKey: 'tskey-auth-abcdefgh123' } : {}) },
  scriptUrl: 'https://hive5.run/runner.sh',
  pairingToken: { id: 'tok-1', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() } as RunnerInstallCommandResponse['pairingToken'],
  tailscaleAuthKey: null,
});

let tailscale: TailscaleStatus = { connected: false, installed: false };
let tokenDevice: string | null = null;

function routes(path: string): unknown {
  if (path === '/api/runners/tailscale') return tailscale;
  if (path === '/api/runners/tailscale/devices') return { devices: [], truncated: false };
  if (path === '/api/runners/devices') return { devices: tokenDevice ? [{ id: tokenDevice, name: 'vps-1', online: true, os: 'linux', ownerId: 'u1', sharedWith: [] }] : [] };
  if (path === '/api/runners/pairing-tokens') return { tokens: [{ id: 'tok-1', deviceId: tokenDevice }] };
  if (path.startsWith('/api/orgs/'))
    return {
      members: [
        { userId: 'a1', role: 'owner', user: { name: 'Ala' } },
        { userId: 'u1', role: 'member', user: { name: 'Bob' } },
      ],
    };
  throw new Error(`unexpected GET ${path}`);
}

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  setLocalePreference('en');
  tailscale = { connected: false, installed: false };
  tokenDevice = null;
  get.mockImplementation(async (path: string) => routes(path));
  vps.tailscaleStatus.mockResolvedValue({ installed: true, running: true, loggedIn: true, backendState: 'Running', tailnet: 't', magicDnsSuffix: 't.ts.net', selfNode: null, peers: [], detail: null });
  vps.onInstallEvent.mockResolvedValue(() => {});
  session.hasRole.mockReturnValue(true);
  caps['runner-install-command'] = true;
  modulesOff.clear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocalePreference('pl');
});

describe('AddVpsDialog (PLQ-534)', () => {
  it('desktop: confirms the host key explicitly, installs with progress and waits for the device', async () => {
    let emit: (e: VpsInstallEvent) => void = () => {};
    vps.onInstallEvent.mockImplementation(async (h: (e: VpsInstallEvent) => void) => {
      emit = h;
      return () => {};
    });
    let finish: () => void = () => {};
    vps.installRunner.mockImplementation(() => new Promise((resolve) => (finish = () => resolve({ installId: 'x', tail: [] }))));
    vps.probe.mockResolvedValueOnce(probe()).mockResolvedValueOnce(probe({ trusted: true, login: { state: 'ok' } }));
    vps.trustHost.mockResolvedValue({ keyType: 'ssh-ed25519', fingerprint: FP });
    post.mockResolvedValue(minted());
    wrap(<AddVpsDialog onClose={() => {}} desktop />);

    fireEvent.change(screen.getByLabelText('SSH address'), { target: { value: 'root@vps-1.example.com' } });
    fireEvent.change(screen.getByLabelText('Device name (optional)'), { target: { value: 'vps 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText(FP)).toBeTruthy();
    expect(vps.probe).toHaveBeenCalledWith('root@vps-1.example.com');
    expect(vps.trustHost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'It matches, trust it' }));

    await waitFor(() => expect(vps.installRunner).toHaveBeenCalled());
    expect(vps.trustHost).toHaveBeenCalledWith('root@vps-1.example.com', FP);
    expect(post).toHaveBeenCalledWith('/api/runners/install-command', { useAsMyDevice: true, name: 'vps 1' }, runnerInstallCommandResponseSchema);
    const [host, installId, args] = vps.installRunner.mock.calls[0] as [string, string, unknown];
    expect(host).toBe('root@vps-1.example.com');
    expect(args).toEqual(minted().args);

    act(() => {
      emit({ type: 'step', installId, step: 'download' });
      emit({ type: 'line', installId, stream: 'stdout', text: 'Hive5: downloading hive5-core' });
    });
    expect(screen.getByText('Download the installer').closest('li')?.getAttribute('data-state')).toBe('current');
    expect(screen.getByText('Check curl and sudo').closest('li')?.getAttribute('data-state')).toBe('done');
    expect(screen.getByText('Hive5: downloading hive5-core')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel the install' })).toBeTruthy();

    tokenDevice = 'd9';
    await act(async () => finish());
    expect(await screen.findByText('Server added:')).toBeTruthy();
    expect(screen.getByText('vps-1')).toBeTruthy();
  });

  it('cancel stops the running install', async () => {
    vps.probe.mockResolvedValue(probe({ trusted: true, login: { state: 'ok' } }));
    vps.installRunner.mockImplementation(() => new Promise(() => {}));
    vps.cancelInstall.mockResolvedValue(true);
    post.mockResolvedValue(minted());
    wrap(<AddVpsDialog onClose={() => {}} desktop />);
    fireEvent.change(screen.getByLabelText('SSH address'), { target: { value: 'vps-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(vps.installRunner).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the install' }));
    expect(vps.cancelInstall).toHaveBeenCalledWith(vps.installRunner.mock.calls[0]![1]);
  });

  it('sudo with a password: a clear message and the same copy-paste command', async () => {
    vps.probe.mockResolvedValue(probe({ trusted: true, login: { state: 'ok' } }));
    vps.installRunner.mockRejectedValue(new PlatformCommandError({ kind: 'Vps', code: 'sudoPasswordRequired', message: 'sudo: a password is required' }));
    post.mockResolvedValue(minted());
    wrap(<AddVpsDialog onClose={() => {}} desktop />);
    fireEvent.change(screen.getByLabelText('SSH address'), { target: { value: 'ubuntu@vps-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('sudo on the server needs a password. Run the install command on the server yourself')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show the command' }));
    expect((await screen.findByTestId('install-command')).textContent).toBe(minted().command);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a refused SSH login is explained before anything is minted', async () => {
    vps.probe.mockResolvedValue(probe({ trustedByUserFile: true, login: { state: 'failed', code: 'authFailed', message: 'Permission denied (publickey).' } }));
    wrap(<AddVpsDialog onClose={() => {}} desktop />);
    fireEvent.change(screen.getByLabelText('SSH address'), { target: { value: 'vps-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText(/SSH key login was refused/)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('browser (PLQ-586): a command without any secret, approved by code; no token is minted', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    wrap(<AddVpsDialog onClose={() => {}} desktop={false} />);
    expect(screen.queryByLabelText('SSH address')).toBeNull();
    fireEvent.change(screen.getByLabelText('Device name (optional)'), { target: { value: 'Build VPS' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create the command' }));
    const cmd = (await screen.findByTestId('pair-command')).textContent;
    expect(cmd).toBe("curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server https://hive.example.com --name 'Build VPS'");
    expect(cmd).not.toMatch(/hive_rpt_|TOKEN/);
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(cmd);
    expect(screen.getByText('Waiting for you to approve the machine…')).toBeTruthy();
    tokenDevice = 'dev-9';
    expect(await screen.findByText('Server added', { exact: false }, { timeout: 7_000 })).toBeTruthy();
  }, 10_000);

  it('browser: the one-time token command stays as an explicit fallback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    post.mockResolvedValue(minted());
    wrap(<AddVpsDialog onClose={() => {}} desktop={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create the command' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use a one-time token instead' }));
    expect((await screen.findByTestId('install-command')).textContent).toBe(minted().command);
    expect(screen.getByText(/works once and expires at/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy the command' }));
    expect(writeText).toHaveBeenCalledWith(minted().command);
    expect(screen.getByText('Waiting for the server to connect…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use the command without a secret' }));
    expect(await screen.findByTestId('pair-command')).toBeTruthy();
  });

  it('offers joining the tailnet only when Tailscale is installed and can create auth keys (PLQ-637)', async () => {
    post.mockResolvedValue(minted(true));
    const first = wrap(<AddVpsDialog onClose={() => {}} desktop={false} />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/runners/tailscale', tailscaleStatusSchema));
    expect(screen.queryByRole('switch', { name: 'Add the server to your tailnet' })).toBeNull();
    expect(get).not.toHaveBeenCalledWith('/api/runners/tailscale/devices', tailscaleDevicesResponseSchema);
    first.unmount();

    tailscale = { connected: false, installed: true };
    const second = wrap(<AddVpsDialog onClose={() => {}} desktop={false} />);
    await waitFor(() => expect(get.mock.calls.filter((c) => c[0] === '/api/runners/tailscale')).toHaveLength(2));
    expect(screen.queryByRole('switch', { name: 'Add the server to your tailnet' })).toBeNull();
    second.unmount();

    tailscale = {
      connected: true,
      installed: true,
      authKind: 'oauth',
      tailnet: '-',
      scopes: [],
      capabilities: ['devices:read', 'auth_keys'],
      secretReadable: true,
      connectedBy: 'u1',
      connectedAt: '',
      updatedAt: '',
      verifiedAt: '',
    };
    wrap(<AddVpsDialog onClose={() => {}} desktop={false} />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Add the server to your tailnet' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create the command' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/runners/install-command', { useAsMyDevice: true, tailscale: {} }, runnerInstallCommandResponseSchema));
    expect(await screen.findByText(/one-time Tailscale auth key/)).toBeTruthy();
  });

  it('shows no Tailscale option and asks nothing about Tailscale while the tailscale module is off (D98)', async () => {
    modulesOff.add('tailscale');
    tailscale = {
      connected: true,
      installed: true,
      authKind: 'oauth',
      tailnet: '-',
      scopes: [],
      capabilities: ['devices:read', 'auth_keys'],
      secretReadable: true,
      connectedBy: 'u1',
      connectedAt: '',
      updatedAt: '',
      verifiedAt: '',
    };
    vps.tailscaleStatus.mockResolvedValue({ installed: true, running: false, loggedIn: false, backendState: 'Stopped', tailnet: null, magicDnsSuffix: null, selfNode: null, peers: [], detail: null });
    wrap(<AddVpsDialog onClose={() => {}} desktop />);
    expect(await screen.findByLabelText('SSH address')).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByRole('switch', { name: 'Add the server to your tailnet' })).toBeNull();
    expect(get).not.toHaveBeenCalledWith('/api/runners/tailscale', tailscaleStatusSchema);
    expect(vps.tailscaleStatus).not.toHaveBeenCalled();
  });
});

describe('AddVpsButton', () => {
  it('members are told to ask an admin instead of getting a failing button', async () => {
    session.hasRole.mockReturnValue(false);
    wrap(<AddVpsButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Add server (VPS)' }));
    expect(screen.getByText('Ask an admin')).toBeTruthy();
    expect(await screen.findByText('Admins: Ala')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('is hidden on a server without the install command', () => {
    caps['runner-install-command'] = false;
    wrap(<AddVpsButton />);
    expect(screen.queryByRole('button', { name: 'Add server (VPS)' })).toBeNull();
  });
});
