import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { platform, type LocalServerProgress, type LocalServerStatus } from '@/platform';
import { FirstRunPage } from '../FirstRunPage';
import { LoginPage } from '../LoginPage';
import { VPS_INSTALL_COMMAND } from './VpsStep';
import { consumeInviteLinkFromLocation } from './invite-token';
import { clearPendingSetupToken, consumeSetupLinkFromLocation, knownSetupToken, readSetupFragment, savePendingSetupToken } from './setup-token';

const LOCAL_URL = 'http://127.0.0.1:5480';
const TOKEN = 'hive_setup_abcdefghijklmnopqrstuvwxyz';

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

function setLocalAvailable(available: boolean) {
  Object.defineProperty(platform.localServer, 'available', { value: available, configurable: true });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function apiError(status: number, code: string, message = code) {
  return json({ error: { code, message } }, status);
}

type Route = (body: unknown) => Response | Promise<Response>;
function fakeServer(routes: Record<string, Route>) {
  const calls: { key: string; body: unknown }[] = [];
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input, 'http://localhost').pathname;
    const key = `${init?.method ?? 'GET'} ${path}`;
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ key, body });
    const route = routes[key];
    if (!route) return apiError(404, 'not_found');
    return route(body);
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

const user = { id: 'u1', email: 'ada@example.com', name: 'Ada', avatarUrl: null, createdAt: '2026-01-01T00:00:00.000Z' };
const authOk = () => json({ token: 'session-token', expiresAt: '2027-01-01T00:00:00.000Z', user });

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setLocalAvailable(false);
});

describe('first-run wizard (PLQ-527)', () => {
  it('offers three paths as radio cards; "Run on this computer" is unavailable with a reason outside the desktop app', () => {
    setLocalAvailable(false);
    wrap(<FirstRunPage onDone={vi.fn()} />);
    expect(screen.getByRole('radio', { name: /Połącz z serwerem/ })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Postaw na swoim serwerze \(VPS\)/ })).toBeTruthy();
    const local = screen.getByRole('radio', { name: /Postaw na tym komputerze/ });
    expect(local.getAttribute('aria-disabled')).toBe('true');
    expect(local.textContent).toContain('Tylko w aplikacji desktopowej Hive5.');
  });

  it('starts on "Connect to a server"; the arrow keys move the choice and skip an unavailable path', () => {
    setLocalAvailable(false);
    wrap(<FirstRunPage onDone={vi.fn()} />);
    const connect = screen.getByRole('radio', { name: /Połącz z serwerem/ });
    expect(connect.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByLabelText('Adres serwera')).toBeTruthy();
    fireEvent.keyDown(connect, { key: 'ArrowRight' });
    expect(screen.getByRole('radio', { name: /Postaw na swoim serwerze/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('vps-command')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /Postaw na tym komputerze/ }));
    expect(screen.getByRole('radio', { name: /Postaw na swoim serwerze/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('connect: probes the address, saves it and finishes', async () => {
    const probe = vi.spyOn(platform, 'probeServer').mockResolvedValue();
    const save = vi.spyOn(platform, 'setServerUrl').mockResolvedValue();
    const onDone = vi.fn();
    wrap(<FirstRunPage onDone={onDone} />);
    fireEvent.click(screen.getByRole('radio', { name: /Połącz z serwerem/ }));
    fireEvent.change(screen.getByLabelText('Adres serwera'), { target: { value: 'hive.example.com/' } });
    fireEvent.click(screen.getByRole('button', { name: 'Połącz' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(probe).toHaveBeenCalledWith('https://hive.example.com');
    expect(save).toHaveBeenCalledWith('https://hive.example.com');
  });

  it('local happy path: Docker ready, Start, then the app switches to the local server', async () => {
    setLocalAvailable(true);
    let state: LocalServerStatus = { state: 'notSetUp' };
    vi.spyOn(platform.localServer, 'status').mockImplementation(async () => state);
    const start = vi.spyOn(platform.localServer, 'start').mockImplementation(async () => {
      state = { state: 'running', url: LOCAL_URL, port: 5480 };
      return state;
    });
    const save = vi.spyOn(platform, 'setServerUrl').mockResolvedValue();
    const onDone = vi.fn();
    wrap(<FirstRunPage onDone={onDone} pollMs={50} />);
    fireEvent.click(screen.getByRole('radio', { name: /Postaw na tym komputerze/ }));
    const states = await screen.findByTestId('local-server-state');
    await waitFor(() => expect(states.textContent).toContain('Gotowy'));
    expect(states.textContent).toContain('Nieskonfigurowany');
    fireEvent.click(screen.getByRole('button', { name: 'Uruchom serwer' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(start).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(LOCAL_URL);
  });

  it('local: start shows the current step and a progress bar from the native progress events', async () => {
    setLocalAvailable(true);
    vi.spyOn(platform.localServer, 'status').mockResolvedValue({ state: 'notSetUp' });
    let emit: (p: LocalServerProgress) => void = () => {};
    vi.spyOn(platform.localServer, 'onProgress').mockImplementation(async (handler) => {
      emit = handler;
      return () => {};
    });
    vi.spyOn(platform.localServer, 'start').mockImplementation(() => new Promise(() => {}));
    wrap(<FirstRunPage onDone={vi.fn()} pollMs={50} />);
    fireEvent.click(screen.getByRole('radio', { name: /Postaw na tym komputerze/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Uruchom serwer' }));
    act(() => emit({ step: 'pullingImages', done: 1, total: 2 }));
    const bar = await screen.findByRole('progressbar');
    await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('40'));
    expect(screen.getByTestId('local-server-progress').textContent).toContain('Krok 3 z 5: Pobieram obrazy');
    expect(screen.getByTestId('local-server-progress').textContent).toContain('obrazy: 1 z 2');
  });

  it('local: Docker missing shows the chip and an install link, no Start', async () => {
    setLocalAvailable(true);
    vi.spyOn(platform.localServer, 'status').mockResolvedValue({ state: 'dockerMissing' });
    const open = vi.spyOn(platform, 'openExternal').mockResolvedValue();
    wrap(<FirstRunPage onDone={vi.fn()} pollMs={1000} />);
    fireEvent.click(screen.getByRole('radio', { name: /Postaw na tym komputerze/ }));
    const chip = await screen.findByText('Brak');
    expect(chip.closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning');
    expect(screen.getByText(/Zainstaluj Docker Desktop/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Uruchom serwer' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zainstaluj Dockera' }));
    expect(open).toHaveBeenCalledWith('https://docs.docker.com/get-started/get-docker/');
  });

  it('local: a start that does not become healthy says so and offers Start again', async () => {
    setLocalAvailable(true);
    vi.spyOn(platform.localServer, 'status').mockResolvedValue({ state: 'stopped', port: 5480 });
    vi.spyOn(platform.localServer, 'start').mockResolvedValue({ state: 'unhealthy', url: LOCAL_URL, port: 5480, detail: null });
    const save = vi.spyOn(platform, 'setServerUrl').mockResolvedValue();
    wrap(<FirstRunPage onDone={vi.fn()} pollMs={1000} />);
    fireEvent.click(screen.getByRole('radio', { name: /Postaw na tym komputerze/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Uruchom serwer' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Serwer nie zdążył się uruchomić');
    expect(save).not.toHaveBeenCalled();
  });

  it('VPS: shows the command, keeps checking until the server answers, then keeps the token for the admin step', async () => {
    const probe = vi.spyOn(platform, 'probeServer').mockRejectedValueOnce(new Error('connection refused')).mockRejectedValueOnce(new Error('connection refused')).mockResolvedValue();
    const save = vi.spyOn(platform, 'setServerUrl').mockResolvedValue();
    const onDone = vi.fn();
    wrap(<FirstRunPage onDone={onDone} pollMs={10} />);
    fireEvent.click(screen.getByRole('radio', { name: /Postaw na swoim serwerze/ }));
    expect(screen.getByTestId('vps-command').textContent).toBe(VPS_INSTALL_COMMAND);
    fireEvent.change(screen.getByLabelText('Adres serwera'), { target: { value: 'https://hive.example.com' } });
    fireEvent.change(screen.getByLabelText('Token konfiguracji'), { target: { value: TOKEN } });
    fireEvent.click(screen.getByRole('button', { name: 'Sprawdź' }));
    expect(await screen.findByText(/Czekam, aż serwer pod adresem https:\/\/hive.example.com odpowie/)).toBeTruthy();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(probe).toHaveBeenCalledTimes(3);
    expect(save).toHaveBeenCalledWith('https://hive.example.com');
    expect(JSON.parse(sessionStorage.getItem('hive5.pendingSetupToken:https://hive.example.com') ?? '{}')).toEqual({ token: TOKEN });
  });

  it('VPS: a token without the hive_setup_ prefix is refused before checking', () => {
    const probe = vi.spyOn(platform, 'probeServer').mockResolvedValue();
    wrap(<FirstRunPage onDone={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: /Postaw na swoim serwerze/ }));
    fireEvent.change(screen.getByLabelText('Adres serwera'), { target: { value: 'https://hive.example.com' } });
    fireEvent.change(screen.getByLabelText('Token konfiguracji'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sprawdź' }));
    expect(screen.getByText('Token konfiguracji zaczyna się od hive_setup_.')).toBeTruthy();
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('sign-in page: first admin and password sign-in (PLQ-527)', () => {
  const config =
    (over: Record<string, unknown> = {}) =>
    () =>
      json({ google: false, devLogin: false, password: false, version: '1.0.0', ...over });

  it('a server that needs setup: the local server token is prefilled and hidden, and the admin is created', async () => {
    setLocalAvailable(true);
    vi.spyOn(platform, 'serverUrl').mockReturnValue(LOCAL_URL);
    vi.spyOn(platform.localServer, 'status').mockResolvedValue({ state: 'running', url: LOCAL_URL, port: 5480 });
    vi.spyOn(platform.localServer, 'setupToken').mockResolvedValue(TOKEN);
    const calls = fakeServer({ 'GET /auth/config': config(), 'GET /api/setup': () => json({ needsSetup: true }), 'POST /api/setup/admin': authOk });
    wrap(<LoginPage />);
    expect(await screen.findByText('Token konfiguracji został odczytany z tego komputera.')).toBeTruthy();
    expect(screen.queryByDisplayValue(TOKEN)).toBeNull();
    fireEvent.change(screen.getByLabelText('Imię i nazwisko'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz konto i zaloguj' }));
    await waitFor(() => expect(calls.some((c) => c.key === 'POST /api/setup/admin')).toBe(true));
    expect(calls.find((c) => c.key === 'POST /api/setup/admin')?.body).toEqual({ token: TOKEN, email: 'ada@example.com', name: 'Ada', password: 'correct horse battery', client: 'web' });
  });

  it('a browser on a server that needs setup asks for the token; errors are mapped to clear messages', async () => {
    let reply = () => apiError(403, 'invalid_setup_token', 'Invalid setup token');
    fakeServer({ 'GET /auth/config': config(), 'GET /api/setup': () => json({ needsSetup: true }), 'POST /api/setup/admin': () => reply() });
    wrap(<LoginPage />);
    const token = await screen.findByLabelText('Token konfiguracji');
    expect(screen.getByText('Co najmniej 12 znaków.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Imię i nazwisko'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ada@example.com' } });
    fireEvent.change(token, { target: { value: 'hive_setup_wrong' } });

    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz konto i zaloguj' }));
    expect(await screen.findByText('Hasło jest za krótkie: użyj co najmniej 12 znaków.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz konto i zaloguj' }));
    expect(await screen.findByText(/Ten token konfiguracji jest nieprawidłowy/)).toBeTruthy();

    reply = () => apiError(429, 'rate_limited', 'Too many requests');
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz konto i zaloguj' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Za dużo prób. Odczekaj minutę i spróbuj ponownie.');
  });

  it('already set up: the server says so and the page switches to sign-in', async () => {
    let needsSetup = true;
    fakeServer({
      'GET /auth/config': config({ password: true }),
      'GET /api/setup': () => json({ needsSetup }),
      'POST /api/setup/admin': () => {
        needsSetup = false;
        return apiError(409, 'already_set_up', 'Already set up');
      },
    });
    sessionStorage.setItem('hive5.pendingSetupToken:', JSON.stringify({ token: TOKEN }));
    wrap(<LoginPage />);
    expect(await screen.findByText('Token konfiguracji został odczytany z tego komputera.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Imię i nazwisko'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz konto i zaloguj' }));
    expect(await screen.findByRole('button', { name: 'Zaloguj' })).toBeTruthy();
    expect(sessionStorage.getItem('hive5.pendingSetupToken:')).toBeNull();
  });

  it('password sign-in: shown when the server supports it; wrong credentials and success', async () => {
    let reply: Route = () => apiError(401, 'invalid_credentials', 'Invalid credentials');
    const calls = fakeServer({ 'GET /auth/config': config({ password: true }), 'GET /api/setup': () => json({ needsSetup: false }), 'POST /api/auth/password': (b) => reply(b) });
    wrap(<LoginPage />);
    const form = await screen.findByRole('form', { name: 'E-mail i hasło' });
    expect(screen.queryByRole('button', { name: 'Kontynuuj z Google' })).toBeNull();
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'not the password' } });
    fireEvent.submit(form);
    expect((await screen.findByRole('alert')).textContent).toBe('Nieprawidłowy e-mail lub hasło.');
    expect(screen.getByLabelText('Hasło').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('E-mail').getAttribute('aria-invalid')).toBeNull();

    reply = () => apiError(403, 'forbidden', 'No access');
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('To konto nie ma dostępu do tego serwera Hive5'));

    reply = authOk;
    fireEvent.submit(form);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByLabelText('Hasło').getAttribute('aria-invalid')).toBeNull();
    reply = () => json({ error: { code: 'rate_limited', message: 'Too many failed attempts. Try again in 5 s', key: 'tooManyLoginAttemptsSeconds', params: { seconds: 5 } } }, 429);
    fireEvent.click(screen.getByRole('button', { name: 'Zaloguj' }));
    expect(await screen.findByText('Zbyt wiele nieudanych prób. Spróbuj ponownie za 5 s')).toBeTruthy();
    expect(calls.filter((c) => c.key === 'POST /api/auth/password').at(-1)?.body).toEqual({ email: 'ada@example.com', password: 'not the password', client: 'web' });
  });

  it('no password sign-in on the server: no password form, Google stays', async () => {
    fakeServer({ 'GET /auth/config': config({ google: true }), 'GET /api/setup': () => json({ needsSetup: false }) });
    wrap(<LoginPage />);
    expect(await screen.findByRole('button', { name: 'Kontynuuj z Google' })).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'E-mail i hasło' })).toBeNull();
  });
});

describe('setup link from the server installer (PLQ-583)', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('reads only a well-formed token from the fragment', () => {
    expect(readSetupFragment(`#setup=${TOKEN}`)).toBe(TOKEN);
    expect(readSetupFragment(`setup=${TOKEN}`)).toBe(TOKEN);
    expect(readSetupFragment('#setup=hive_setup_')).toBeNull();
    expect(readSetupFragment('#setup=hive_rpt_abc')).toBeNull();
    expect(readSetupFragment('#other=1')).toBeNull();
    expect(readSetupFragment('')).toBeNull();
  });

  it('browser: takes the token out of the address and history entry, and the admin form has it', async () => {
    window.history.pushState({ keep: 1 }, '', `/?x=1#setup=${TOKEN}`);
    expect(consumeSetupLinkFromLocation()).toBe(true);
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?x=1');
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.history.state).toEqual({ keep: 1 });
    expect(JSON.parse(sessionStorage.getItem('hive5.pendingSetupToken:') ?? '{}')).toEqual({ token: TOKEN, from: 'link' });

    const calls = fakeServer({
      'GET /auth/config': () => json({ google: false, devLogin: false, password: true, version: '1.0.0' }),
      'GET /api/setup': () => json({ needsSetup: true }),
      'POST /api/setup/admin': authOk,
    });
    wrap(<LoginPage />);
    expect(await screen.findByText('Token konfiguracji przyszedł z linkiem konfiguracji.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Imię i nazwisko'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz konto i zaloguj' }));
    await waitFor(() => expect(calls.some((c) => c.key === 'POST /api/setup/admin')).toBe(true));
    expect(calls.find((c) => c.key === 'POST /api/setup/admin')?.body).toMatchObject({ token: TOKEN, email: 'ada@example.com' });
    await waitFor(() => expect(sessionStorage.getItem('hive5.pendingSetupToken:')).toBeNull());
  });

  it('browser: a malformed setup fragment is cleared too, other fragments are left alone', () => {
    window.history.replaceState(null, '', '/#setup=not-a-token');
    expect(consumeSetupLinkFromLocation()).toBe(false);
    expect(window.location.hash).toBe('');
    expect(sessionStorage.getItem('hive5.pendingSetupToken:')).toBeNull();
    window.history.replaceState(null, '', '/#section');
    expect(consumeSetupLinkFromLocation()).toBe(false);
    expect(window.location.hash).toBe('#section');
  });

  it('desktop: a hive5://setup link fills in the server and keeps the token for that server only', async () => {
    const url = 'https://hive.example.com';
    vi.spyOn(platform, 'onSetupLink').mockImplementation((listener) => {
      listener({ serverUrl: url, token: TOKEN });
      return () => undefined;
    });
    wrap(<FirstRunPage onDone={vi.fn()} />);
    const address = (await screen.findByLabelText('Adres serwera')) as HTMLInputElement;
    expect(address.value).toBe(url);
    expect(JSON.parse(sessionStorage.getItem(`hive5.pendingSetupToken:${url}`) ?? '{}')).toEqual({ token: TOKEN, from: 'link' });
  });

  it('keeps one pending token per server: another server neither overwrites nor clears it', async () => {
    const current = 'https://hive.example.com';
    const other = 'https://other.example.com';
    vi.spyOn(platform, 'serverUrl').mockReturnValue(current);
    savePendingSetupToken(current, TOKEN, 'link');
    savePendingSetupToken(other, `${TOKEN}2`, 'link');
    expect(await knownSetupToken()).toEqual({ token: TOKEN, from: 'link' });
    clearPendingSetupToken(other);
    expect(await knownSetupToken()).toEqual({ token: TOKEN, from: 'link' });
    clearPendingSetupToken(current);
    expect(await knownSetupToken()).toBeNull();
  });

  it('desktop: a setup link for the current server fills in the token and keeps what was typed; a later link replaces the token', async () => {
    const calls = fakeServer({
      'GET /auth/config': () => json({ google: false, devLogin: false, password: true, version: '1.0.0' }),
      'GET /api/setup': () => json({ needsSetup: true }),
      'POST /api/setup/admin': authOk,
    });
    let openLink: (link: { serverUrl: string; token: string }) => void = () => {};
    vi.spyOn(platform, 'onSetupLink').mockImplementation((listener) => {
      openLink = listener;
      return () => undefined;
    });
    wrap(<LoginPage />);
    fireEvent.change(await screen.findByLabelText('Imię i nazwisko'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Token konfiguracji'), { target: { value: 'typed' } });
    act(() => openLink({ serverUrl: platform.serverUrl(), token: TOKEN }));
    expect(await screen.findByText('Token konfiguracji przyszedł z linkiem konfiguracji.')).toBeTruthy();
    expect((screen.getByLabelText('Imię i nazwisko') as HTMLInputElement).value).toBe('Ada');
    expect((screen.getByLabelText('E-mail') as HTMLInputElement).value).toBe('ada@example.com');

    fireEvent.click(screen.getByRole('button', { name: 'Pokaż lub zmień' }));
    act(() => openLink({ serverUrl: platform.serverUrl(), token: `${TOKEN}2` }));
    expect(await screen.findByTestId('setup-token-filled')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz konto i zaloguj' }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'POST /api/setup/admin')?.body).toMatchObject({ token: `${TOKEN}2`, name: 'Ada', email: 'ada@example.com', password: 'correct horse battery' }),
    );
  });
});

describe('invite link (PLQ-858)', () => {
  const INVITE = `hive_invite_${'a'.repeat(43)}`;
  const routes = {
    'GET /auth/config': () => json({ google: true, devLogin: false, password: true, signup: true, version: '1.0.0' }),
    'GET /api/setup': () => json({ needsSetup: false }),
  };
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('browser: the link opens the sign-up form, leaves the address and is sent once', async () => {
    window.history.replaceState(null, '', `/?x=1#invite=${INVITE}`);
    expect(consumeInviteLinkFromLocation()).toBe(true);
    expect(window.location.href).not.toContain(INVITE);
    const calls = fakeServer({ ...routes, 'POST /api/auth/signup': authOk });
    wrap(<LoginPage />);
    const field = (await screen.findByLabelText('Link z zaproszenia')) as HTMLInputElement;
    expect(field.value).toBe(INVITE);
    fireEvent.change(screen.getByLabelText('Imię i nazwisko'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Załóż konto' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/auth/signup')?.body).toMatchObject({ email: 'ada@example.com', inviteToken: INVITE }));
    await waitFor(() => expect(sessionStorage.getItem('hive5.pendingInviteToken')).toBeNull());
  });

  it('without an invite link the form asks for one instead of calling the server; a pasted message works', async () => {
    const calls = fakeServer({ ...routes, 'POST /api/auth/signup': authOk });
    wrap(<LoginPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Nie masz konta? Załóż je' }));
    fireEvent.change(screen.getByLabelText('Imię i nazwisko'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Hasło'), { target: { value: 'correct horse battery' } });
    fireEvent.change(screen.getByLabelText('Link z zaproszenia'), { target: { value: 'https://hive.example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Załóż konto' }));
    expect(await screen.findByText(/To nie jest link z zaproszenia/)).toBeTruthy();
    expect(calls.some((c) => c.key === 'POST /api/auth/signup')).toBe(false);
    fireEvent.change(screen.getByLabelText('Link z zaproszenia'), { target: { value: `https://hive.example.com/#invite=${INVITE}` } });
    fireEvent.click(screen.getByRole('button', { name: 'Załóż konto' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/auth/signup')?.body).toMatchObject({ inviteToken: INVITE }));
  });

  it('desktop: a hive5://join link on the sign-in page of that server opens the form with the token', async () => {
    fakeServer(routes);
    vi.spyOn(platform, 'onJoinLink').mockImplementation((listener) => {
      listener({ serverUrl: platform.serverUrl(), inviteToken: INVITE });
      return () => undefined;
    });
    wrap(<LoginPage />);
    expect(((await screen.findByLabelText('Link z zaproszenia')) as HTMLInputElement).value).toBe(INVITE);
  });
});
