import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { platform, PlatformCommandError, type VpsProbe } from '@/platform';
import { LoginPage } from '../LoginPage';
import { sshHostFromServerUrl, sshTokenBusy, sshTokenReducer, type SshTokenState } from './ssh-setup-token';

/** PLQ-585: the first-admin form reads the setup token over SSH (fake platform.vps and fetch). */

const TOKEN = 'hive_setup_0123456789abcdef0123456789abcdef';
const SERVER = 'https://hive.example.ts.net:10000';
const FP = `SHA256:${'A'.repeat(43)}`;
const FP2 = `SHA256:${'B'.repeat(43)}`;

const probe = (over: Partial<VpsProbe> = {}): VpsProbe => ({
  target: 'hive.example.ts.net',
  hostPattern: 'hive.example.ts.net',
  keys: [
    { keyType: 'ssh-ed25519', fingerprint: FP },
    { keyType: 'ecdsa-sha2-nistp256', fingerprint: FP2 },
  ],
  trusted: false,
  trustedByUserFile: false,
  keyChanged: false,
  login: { state: 'notChecked' },
  ...over,
});
const trustedOk = () => probe({ trusted: true, login: { state: 'ok' } });

describe('read-the-token-over-SSH state machine', () => {
  const start: SshTokenState = { kind: 'form' };

  it('asks for the fingerprint, trusts only a key the host offered, logs in, then reads', () => {
    let s = sshTokenReducer(start, { type: 'connect', host: 'hive.example.com', dir: '' });
    expect(s).toEqual({ kind: 'probing', host: 'hive.example.com', dir: '', afterTrust: false });
    expect(sshTokenBusy(s)).toBe(true);
    s = sshTokenReducer(s, { type: 'probed', probe: probe() });
    expect(s.kind).toBe('confirmKey');
    expect(sshTokenReducer(s, { type: 'confirmKey', fingerprint: `SHA256:${'C'.repeat(43)}` })).toBe(s);
    s = sshTokenReducer(s, { type: 'confirmKey', fingerprint: FP2 });
    expect(s).toMatchObject({ kind: 'trusting', fingerprint: FP2 });
    s = sshTokenReducer(s, { type: 'trusted' });
    expect(s).toEqual({ kind: 'probing', host: 'hive.example.com', dir: '', afterTrust: true });
    s = sshTokenReducer(s, { type: 'probed', probe: trustedOk() });
    expect(s).toEqual({ kind: 'reading', host: 'hive.example.com', dir: '' });
  });

  it('skips the confirmation for a host ~/.ssh/known_hosts trusts; a key gone after trusting is a problem', () => {
    const probing: SshTokenState = { kind: 'probing', host: 'h', dir: '/opt/hive5', afterTrust: false };
    expect(sshTokenReducer(probing, { type: 'probed', probe: probe({ trustedByUserFile: true, login: { state: 'ok' } }) })).toEqual({ kind: 'reading', host: 'h', dir: '/opt/hive5' });
    expect(sshTokenReducer({ ...probing, afterTrust: true }, { type: 'probed', probe: probe() })).toMatchObject({ kind: 'problem', problem: { code: 'hostKeyMismatch' } });
    const failed = sshTokenReducer(probing, { type: 'probed', probe: probe({ trusted: true, login: { state: 'failed', code: 'authFailed', message: 'Permission denied' } }) });
    expect(failed).toMatchObject({ kind: 'problem', problem: { code: 'authFailed', raw: true } });
    expect(sshTokenReducer(failed, { type: 'connect', host: 'h', dir: '/opt/hive5' }).kind).toBe('probing');
    expect(sshTokenReducer(failed, { type: 'back' })).toEqual({ kind: 'form' });
  });

  it('suggests the server host for SSH, never this computer', () => {
    expect(sshHostFromServerUrl(SERVER)).toBe('hive.example.ts.net');
    expect(sshHostFromServerUrl('http://192.168.1.20:3000')).toBe('192.168.1.20');
    expect(sshHostFromServerUrl('http://[2001:db8::1]:3000')).toBe('[2001:db8::1]');
    expect(sshHostFromServerUrl('http://127.0.0.1:3560')).toBe('');
    expect(sshHostFromServerUrl('http://localhost:3560')).toBe('');
    expect(sshHostFromServerUrl('')).toBe('');
  });
});

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeServer() {
  const bodies: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input, 'http://localhost').pathname;
      const key = `${init?.method ?? 'GET'} ${path}`;
      if (key === 'GET /auth/config') return json({ google: false, devLogin: false, password: true, version: '1.0.0' });
      if (key === 'GET /api/setup') return json({ needsSetup: true });
      if (key === 'POST /api/setup/admin') {
        bodies.push(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
        return json({ token: 'session-token', expiresAt: '2027-01-01T00:00:00.000Z', user: { id: 'u1', email: 'ada@example.com', name: 'Ada', avatarUrl: null } });
      }
      return json({ error: { code: 'not_found', message: 'not found' } }, 404);
    }),
  );
  return bodies;
}

function desktop(available: boolean) {
  Object.defineProperty(platform.vps, 'available', { value: available, configurable: true });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  desktop(false);
});

describe('first-admin form: the setup token over SSH (PLQ-585)', () => {
  it('confirms the host key, reads the token into the form without ever showing it, and creates the admin', async () => {
    desktop(true);
    vi.spyOn(platform, 'serverUrl').mockReturnValue(SERVER);
    const probes = vi.spyOn(platform.vps, 'probe').mockResolvedValueOnce(probe()).mockResolvedValueOnce(trustedOk());
    const trust = vi.spyOn(platform.vps, 'trustHost').mockResolvedValue({ keyType: 'ssh-ed25519', fingerprint: FP });
    const read = vi.spyOn(platform.vps, 'readSetupToken').mockResolvedValue(TOKEN);
    const bodies = fakeServer();
    wrap(<LoginPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Odczytaj token po SSH' }));
    const host = screen.getByLabelText('Host SSH') as HTMLInputElement;
    expect(host.value).toBe('hive.example.ts.net');
    fireEvent.change(host, { target: { value: 'admin@hive.example.ts.net' } });
    fireEvent.click(screen.getByRole('button', { name: 'Połącz' }));

    // never trusted automatically: the person picks the fingerprint they compared
    const keys = await screen.findAllByRole('button', { name: 'Zaufaj temu kluczowi' });
    expect(screen.getByText(FP)).toBeTruthy();
    fireEvent.click(keys[0]!);
    expect(await screen.findByText('Token konfiguracji został odczytany po SSH z admin@hive.example.ts.net.')).toBeTruthy();
    expect(trust).toHaveBeenCalledWith('admin@hive.example.ts.net', FP);
    expect(probes).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledWith('admin@hive.example.ts.net', null);
    // the token is in no input, text or attribute
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(screen.queryByDisplayValue(TOKEN)).toBeNull();

    fireEvent.change(screen.getByLabelText('Imię i nazwisko'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz konto i zaloguj' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ token: TOKEN, email: 'ada@example.com' });
    // PLQ-591: the host card after setup is prefilled with the SSH host the token came from
    await waitFor(() => expect(sessionStorage.getItem('hive5.offerHostRunner')).toBe('admin@hive.example.ts.net'));
  });

  it('"Use another token" clears a token read over SSH instead of revealing it', async () => {
    desktop(true);
    vi.spyOn(platform, 'serverUrl').mockReturnValue(SERVER);
    vi.spyOn(platform.vps, 'probe').mockResolvedValue(trustedOk());
    vi.spyOn(platform.vps, 'readSetupToken').mockResolvedValue(TOKEN);
    fakeServer();
    wrap(<LoginPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Odczytaj token po SSH' }));
    fireEvent.click(screen.getByRole('button', { name: 'Połącz' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Użyj innego tokenu' }));
    expect((screen.getByLabelText('Token konfiguracji') as HTMLInputElement).value).toBe('');
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  it('several servers on the host: says so and opens the install directory; the directory is passed on', async () => {
    desktop(true);
    vi.spyOn(platform, 'serverUrl').mockReturnValue(SERVER);
    vi.spyOn(platform.vps, 'probe').mockResolvedValue(trustedOk());
    const read = vi
      .spyOn(platform.vps, 'readSetupToken')
      .mockRejectedValueOnce(new PlatformCommandError({ kind: 'Vps', code: 'severalServers', message: 'several' }))
      .mockResolvedValueOnce(TOKEN);
    fakeServer();
    wrap(<LoginPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Odczytaj token po SSH' }));
    fireEvent.click(screen.getByRole('button', { name: 'Połącz' }));
    expect(await screen.findByText('Na tym hoście działa kilka serwerów Hive5. Podaj katalog instalacji tego serwera')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Wstecz' }));
    fireEvent.change(screen.getByLabelText('Katalog instalacji Hive5'), { target: { value: '/home/alice/hive5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Połącz' }));
    expect(await screen.findByTestId('setup-token-filled')).toBeTruthy();
    expect(read).toHaveBeenLastCalledWith('hive.example.ts.net', '/home/alice/hive5');
  });

  it('sudo with a password: explains it and falls back to pasting', async () => {
    desktop(true);
    vi.spyOn(platform, 'serverUrl').mockReturnValue(SERVER);
    vi.spyOn(platform.vps, 'probe').mockResolvedValue(trustedOk());
    vi.spyOn(platform.vps, 'readSetupToken').mockRejectedValue(new PlatformCommandError({ kind: 'Vps', code: 'sudoPasswordRequired', message: 'sudo' }));
    fakeServer();
    wrap(<LoginPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Odczytaj token po SSH' }));
    fireEvent.click(screen.getByRole('button', { name: 'Połącz' }));
    expect(await screen.findByText('sudo na serwerze wymaga hasła, a ta aplikacja nigdy go nie wysyła.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Wkleję go sam' }));
    expect(screen.queryByText('Odczytaj token konfiguracji po SSH')).toBeNull();
    expect(screen.getByLabelText('Token konfiguracji')).toBeTruthy();
  });

  it('a browser has no SSH: only the token field', async () => {
    desktop(false);
    fakeServer();
    wrap(<LoginPage />);
    expect(await screen.findByLabelText('Token konfiguracji')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Odczytaj token po SSH' })).toBeNull();
  });
});
