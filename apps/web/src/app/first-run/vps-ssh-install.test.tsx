import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { platform, PlatformCommandError, type VpsInstallEvent, type VpsProbe } from '@/platform';
import { LoginPage } from '../LoginPage';
import { normalizePublicUrl, serverInstallSteps, serverStepState, vpsSshBusy, vpsSshReducer, type VpsSshPlan, type VpsSshState } from './vps-ssh-install';
import { VPS_INSTALL_COMMAND, VpsStep } from './VpsStep';

/** PLQ-588: "Set up on your own server (VPS)" installs the server over SSH (fake platform.vps). */

const TOKEN = 'hive_setup_0123456789abcdef0123456789abcdef';
const FP = `SHA256:${'A'.repeat(43)}`;
const TS_URL = 'https://hive.example-a.ts.net';
const PLAN: VpsSshPlan = { host: 'root@203.0.113.10', publicUrl: null, installDocker: false };

const probe = (over: Partial<VpsProbe> = {}): VpsProbe => ({
  target: 'root@203.0.113.10',
  hostPattern: '203.0.113.10',
  keys: [{ keyType: 'ssh-ed25519', fingerprint: FP }],
  trusted: false,
  trustedByUserFile: false,
  keyChanged: false,
  login: { state: 'notChecked' },
  ...over,
});
const trustedOk = () => probe({ trusted: true, login: { state: 'ok' } });

describe('VPS install over SSH: state machine', () => {
  it('confirms the key, installs, reads the token, waits for the address', () => {
    let s: VpsSshState = vpsSshReducer({ kind: 'form' }, { type: 'connect', plan: PLAN });
    expect(s).toEqual({ kind: 'probing', plan: PLAN, afterTrust: false });
    s = vpsSshReducer(s, { type: 'probed', probe: probe(), installId: 'i1' });
    expect(s.kind).toBe('confirmKey');
    expect(vpsSshReducer(s, { type: 'confirmKey', fingerprint: `SHA256:${'C'.repeat(43)}` })).toBe(s);
    s = vpsSshReducer(s, { type: 'confirmKey', fingerprint: FP });
    s = vpsSshReducer(s, { type: 'trusted' });
    expect(s).toEqual({ kind: 'probing', plan: PLAN, afterTrust: true });
    s = vpsSshReducer(s, { type: 'probed', probe: trustedOk(), installId: 'i1' });
    expect(s).toMatchObject({ kind: 'installing', installId: 'i1', step: null });
    expect(vpsSshBusy(s)).toBe(true);
    expect(vpsSshReducer(s, { type: 'back' })).toBe(s);
    // progress of another install is ignored
    expect(vpsSshReducer(s, { type: 'installEvent', event: { type: 'step', installId: 'other', step: 'server' } })).toBe(s);
    s = vpsSshReducer(s, { type: 'installEvent', event: { type: 'step', installId: 'i1', step: 'server' } });
    s = vpsSshReducer(s, { type: 'installEvent', event: { type: 'line', installId: 'i1', stream: 'stdout', text: 'Starting Hive5...' } });
    expect(s).toMatchObject({ step: 'server', lines: ['Starting Hive5...'] });
    expect(vpsSshReducer(s, { type: 'installEvent', event: { type: 'line', installId: 'i1', stream: 'stdout', text: `hive5-desktop: url:${TS_URL}` } })).toBe(s);
    s = vpsSshReducer(s, { type: 'installed', serverUrl: TS_URL });
    expect(s).toEqual({ kind: 'reading', plan: PLAN, serverUrl: TS_URL });
    s = vpsSshReducer(s, { type: 'tokenRead', token: TOKEN });
    expect(s).toEqual({ kind: 'waiting', plan: PLAN, serverUrl: TS_URL, token: TOKEN, attempt: 1 });
    s = vpsSshReducer(s, { type: 'attempt' });
    expect(s).toMatchObject({ attempt: 2 });
    expect(vpsSshReducer(s, { type: 'cancel' })).toEqual({ kind: 'form' });
  });

  it('a failed login or a key gone after trusting is a problem; from there: again or back', () => {
    const probing: VpsSshState = { kind: 'probing', plan: PLAN, afterTrust: false };
    const failed = vpsSshReducer(probing, { type: 'probed', probe: probe({ trusted: true, login: { state: 'failed', code: 'authFailed', message: 'Permission denied' } }), installId: 'i' });
    expect(failed).toMatchObject({ kind: 'problem', problem: { code: 'authFailed', raw: true } });
    expect(vpsSshReducer({ ...probing, afterTrust: true }, { type: 'probed', probe: probe(), installId: 'i' })).toMatchObject({ kind: 'problem', problem: { code: 'hostKeyMismatch' } });
    expect(vpsSshReducer(failed, { type: 'connect', plan: PLAN }).kind).toBe('probing');
    expect(vpsSshReducer(failed, { type: 'back' })).toEqual({ kind: 'form' });
  });

  it('shows the tailnet steps only for a tailnet address', () => {
    expect(serverInstallSteps(true)).toEqual(['connect', 'check', 'tailscale', 'server', 'publish', 'done']);
    expect(serverInstallSteps(false)).toEqual(['connect', 'check', 'server', 'done']);
    const steps = serverInstallSteps(false);
    expect(serverStepState(steps, 'connect', 'server')).toBe('done');
    expect(serverStepState(steps, 'server', 'server')).toBe('current');
    expect(serverStepState(steps, 'done', null)).toBe('pending');
    expect(serverStepState(steps, 'server', 'done')).toBe('done');
  });

  it('takes only an https address without a path as the server address', () => {
    expect(normalizePublicUrl(' https://hive.example.com/ ')).toBe('https://hive.example.com');
    expect(normalizePublicUrl('https://hive.example.com:8443')).toBe('https://hive.example.com:8443');
    for (const bad of ['http://hive.example.com', 'https://hive.example.com/app', 'https://a:b@hive.example.com', 'https://hive.example.com/#x', 'hive.example.com', '']) {
      expect(normalizePublicUrl(bad), bad).toBeNull();
    }
  });
});

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

function fakeVps({ install }: { install?: (emit: (e: VpsInstallEvent) => void, installId: string) => Promise<void> } = {}) {
  let handler: ((e: VpsInstallEvent) => void) | null = null;
  vi.spyOn(platform.vps, 'tailscaleStatus').mockResolvedValue({
    installed: true,
    running: true,
    loggedIn: true,
    backendState: 'Running',
    tailnet: 'example.com',
    magicDnsSuffix: 'example-a.ts.net',
    selfNode: null,
    peers: [],
    detail: null,
  });
  const probes = vi.spyOn(platform.vps, 'probe').mockResolvedValueOnce(probe()).mockResolvedValue(trustedOk());
  const trust = vi.spyOn(platform.vps, 'trustHost').mockResolvedValue({ keyType: 'ssh-ed25519', fingerprint: FP });
  vi.spyOn(platform.vps, 'onInstallEvent').mockImplementation(async (h) => {
    handler = h;
    return () => {
      handler = null;
    };
  });
  const installServer = vi.spyOn(platform.vps, 'installServer').mockImplementation(async (_host, installId, args) => {
    const emit = (e: VpsInstallEvent) => handler?.(e);
    await (install ?? (async () => undefined))(emit, installId);
    emit({ type: 'step', installId, step: 'server' });
    emit({ type: 'line', installId, stream: 'stdout', text: '  setup link:   https://x/#setup=hive_setup_***' });
    emit({ type: 'step', installId, step: 'done' });
    return { installId, serverUrl: args.publicUrl ?? TS_URL, tail: [] };
  });
  const read = vi.spyOn(platform.vps, 'readSetupToken').mockResolvedValue(TOKEN);
  const probeServer = vi.spyOn(platform, 'probeServer').mockResolvedValue(undefined as never);
  const setServerUrl = vi.spyOn(platform, 'setServerUrl').mockResolvedValue(undefined as never);
  return { probes, trust, installServer, read, probeServer, setServerUrl };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('first run: set up on your own server over SSH (PLQ-588)', () => {
  it('confirms the host key, installs over a tailnet, reads the token without showing it and connects', async () => {
    const fake = fakeVps();
    const onConnected = vi.fn();
    wrap(<VpsStep ssh onBack={() => undefined} onConnected={onConnected} pollMs={1} />);

    fireEvent.change(screen.getByLabelText('Host SSH'), { target: { value: 'root@203.0.113.10' } });
    expect(screen.getByRole('radio', { name: /Tailscale/ }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Zainstaluj przez SSH' }));

    // never trusted automatically
    fireEvent.click(await screen.findByRole('button', { name: 'Zaufaj temu kluczowi' }));
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    expect(fake.trust).toHaveBeenCalledWith('root@203.0.113.10', FP);
    // Docker only when ticked; no public address: the tailnet
    expect(fake.installServer).toHaveBeenCalledWith('root@203.0.113.10', expect.any(String), { installDocker: false });
    expect(fake.read).toHaveBeenCalledWith('root@203.0.113.10');
    expect(fake.probeServer).toHaveBeenCalledWith(TS_URL);
    expect(fake.setServerUrl).toHaveBeenCalledWith(TS_URL);
    // the token waits for the admin form of this server only, marked as read over SSH from this host
    expect(JSON.parse(sessionStorage.getItem('hive5.pendingSetupToken') ?? 'null')).toEqual({ serverUrl: TS_URL, token: TOKEN, from: 'ssh', host: 'root@203.0.113.10' });
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  it('own https address and "Install Docker": both go to the install; progress and output show', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const fake = fakeVps({
      install: async (emit, installId) => {
        emit({ type: 'step', installId, step: 'check' });
        emit({ type: 'line', installId, stream: 'stdout', text: 'Installing Docker from the distribution packages (apt-get)...' });
        await gate;
      },
    });
    fake.probes.mockReset().mockResolvedValue(trustedOk());
    const onConnected = vi.fn();
    wrap(<VpsStep ssh onBack={() => undefined} onConnected={onConnected} pollMs={1} />);
    fireEvent.change(screen.getByLabelText('Host SSH'), { target: { value: 'admin@hive.example.com' } });
    fireEvent.click(screen.getByRole('radio', { name: /Mój własny adres HTTPS/ }));
    fireEvent.change(screen.getByLabelText('Adres serwera'), { target: { value: 'https://hive.example.com/' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Zainstaluj Dockera, jeśli go brakuje' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zainstaluj przez SSH' }));

    expect(await screen.findByTestId('vps-ssh-log')).toBeTruthy();
    expect(screen.getByText(/Installing Docker/)).toBeTruthy();
    expect(document.querySelector('[data-step="check"]')?.getAttribute('data-state')).toBe('current');
    expect(document.querySelector('[data-step="publish"]')).toBeNull();
    release();
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    expect(fake.installServer).toHaveBeenCalledWith('admin@hive.example.com', expect.any(String), { publicUrl: 'https://hive.example.com', installDocker: true });
    expect(fake.setServerUrl).toHaveBeenCalledWith('https://hive.example.com');
  });

  it('a server that already has its admin: connects without a token', async () => {
    const fake = fakeVps();
    fake.probes.mockReset().mockResolvedValue(trustedOk());
    fake.read.mockRejectedValue(new PlatformCommandError({ kind: 'Vps', code: 'alreadySetUp', message: 'already' }));
    const onConnected = vi.fn();
    wrap(<VpsStep ssh onBack={() => undefined} onConnected={onConnected} pollMs={1} />);
    fireEvent.change(screen.getByLabelText('Host SSH'), { target: { value: 'root@203.0.113.10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zainstaluj przez SSH' }));
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    expect(sessionStorage.getItem('hive5.pendingSetupToken')).toBeNull();
  });

  it('sudo with a password: explains it and offers the one command in a terminal (D64 e1)', async () => {
    const fake = fakeVps();
    fake.probes.mockReset().mockResolvedValue(trustedOk());
    fake.installServer.mockRejectedValue(new PlatformCommandError({ kind: 'Vps', code: 'sudoPasswordRequired', message: 'sudo' }));
    wrap(<VpsStep ssh onBack={() => undefined} onConnected={() => undefined} pollMs={1} />);
    fireEvent.change(screen.getByLabelText('Host SSH'), { target: { value: 'ops@203.0.113.10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zainstaluj przez SSH' }));
    expect(await screen.findByText(/sudo na serwerze wymaga hasła, a ta aplikacja nigdy go nie wysyła/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Uruchom jedną komendę w terminalu' }));
    expect(screen.getByTestId('vps-command').textContent).toBe(VPS_INSTALL_COMMAND);
    expect(screen.getByText('Jedyny krok w terminalu')).toBeTruthy();
    // and back to SSH
    fireEvent.click(screen.getByRole('button', { name: 'Zainstaluj przez SSH' }));
    expect(screen.getByLabelText('Host SSH')).toBeTruthy();
  });

  it('checks the host and the address before connecting', () => {
    const fake = fakeVps();
    wrap(<VpsStep ssh onBack={() => undefined} onConnected={() => undefined} pollMs={1} />);
    fireEvent.change(screen.getByLabelText('Host SSH'), { target: { value: '-oProxyCommand=x' } });
    fireEvent.click(screen.getByRole('radio', { name: /Mój własny adres HTTPS/ }));
    fireEvent.change(screen.getByLabelText('Adres serwera'), { target: { value: 'http://hive.example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zainstaluj przez SSH' }));
    expect(screen.getByText('Podaj host jako host, użytkownik@host albo użytkownik@host:port')).toBeTruthy();
    expect(screen.getByText('Podaj adres https:// bez ścieżki, np. https://hive.example.com')).toBeTruthy();
    expect(fake.probes).not.toHaveBeenCalled();
  });

  it('without SSH (browser, mobile): only the command in a terminal', () => {
    wrap(<VpsStep ssh={false} onBack={() => undefined} onConnected={() => undefined} pollMs={1} />);
    expect(screen.getByTestId('vps-command').textContent).toBe(VPS_INSTALL_COMMAND);
    expect(screen.queryByRole('button', { name: 'Zainstaluj przez SSH' })).toBeNull();
  });
});

describe('the admin form after the SSH install', () => {
  it('fills the token read over SSH without revealing it', async () => {
    const SERVER = TS_URL;
    vi.spyOn(platform, 'serverUrl').mockReturnValue(SERVER);
    sessionStorage.setItem('hive5.pendingSetupToken', JSON.stringify({ serverUrl: SERVER, token: TOKEN, from: 'ssh', host: 'root@203.0.113.10' }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const path = new URL(input, 'http://localhost').pathname;
        const body = path === '/auth/config' ? { google: false, devLogin: false, password: true, version: '1.0.0' } : path === '/api/setup' ? { needsSetup: true } : {};
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    wrap(<LoginPage />);
    expect(await screen.findByText('Token konfiguracji został odczytany po SSH z root@203.0.113.10.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Użyj innego tokenu' }));
    expect((screen.getByLabelText('Token konfiguracji') as HTMLInputElement).value).toBe('');
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });
});
