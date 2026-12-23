import { describe, expect, it, vi } from 'vitest';
import { inviteJoinLink } from '@hive/contracts';
import { isTauri, normalizeServerUrl, parseJoinUrl, parseSetupUrl, platform } from './index';
import { errorMessage } from '@hive/contracts';

describe('platform adapter (browser)', () => {
  it('detects the browser and uses same-origin URLs', () => {
    expect(isTauri()).toBe(false);
    expect(platform.kind).toBe('web');
    expect(platform.serverUrl()).toBe('');
    expect(platform.needsServerSetup()).toBe(false);
    expect(platform.wsUrl()).toMatch(/^ws:\/\/[^/]+\/ws$/);
  });

  it('normalizes server URLs', () => {
    expect(normalizeServerUrl('hive.example.com:10000')).toBe('https://hive.example.com:10000');
    expect(normalizeServerUrl('http://localhost:3560/')).toBe('http://localhost:3560');
    expect(normalizeServerUrl('  https://hive.example.com/base/  ')).toBe('https://hive.example.com/base');
    expect(normalizeServerUrl('')).toBe('');
  });

  it('probes a server with fetch outside the desktop app', async () => {
    const seen: string[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((async (input: string) => {
      seen.push(String(input));
      return String(input).includes('bad') ? new Response('nope', { status: 404 }) : Response.json({ google: true });
    }) as typeof fetch);
    try {
      await expect(platform.probeServer('https://hive.example.com')).resolves.toBeUndefined();
      await expect(platform.probeServer('https://bad.example.com')).rejects.toThrow('404');
      expect(seen).toEqual(['https://hive.example.com/auth/config', 'https://bad.example.com/auth/config']);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('platform.core', () => {
  it('is unavailable in the browser', async () => {
    const { CoreUnavailableError } = await import('./index');
    expect(platform.core.available).toBe(false);
    await expect(platform.core.info()).rejects.toBeInstanceOf(CoreUnavailableError);
    expect(await platform.core.isPaired()).toBe(false);
    expect(await platform.localDevice()).toBeNull();
    const off = await platform.core.onEvent(() => {});
    off();
  });

  it('calls the typed desktop commands and maps command errors', async () => {
    const { PlatformCore, PlatformCommandError, runnerStateLabel } = await import('./index');
    const calls: { cmd: string; args: unknown[] }[] = [];
    const runner = { state: 'connecting', server: 'https://h', deviceId: null, lastError: null, connectedAt: null, activeRuns: 0, projects: {}, repos: {}, maxConcurrentRuns: 2 } as const;
    const record =
      <T>(cmd: string, result: T) =>
      async (...args: unknown[]) => {
        calls.push({ cmd, args });
        return result;
      };
    const core = new PlatformCore(true, {
      commands: async () => ({
        coreRunnerConfigure: record('coreRunnerConfigure', { status: 'ok' as const, data: runner }),
        coreRunnerStatus: record('coreRunnerStatus', { status: 'ok' as const, data: { ...runner, state: 'online' as const } }),
        coreSessionTranscript: record('coreSessionTranscript', {
          status: 'error' as const,
          error: { kind: 'Core' as const, code: -32001, reason: 'session_not_found', message: 'Nie ma takiej sesji' },
        }),
        coreSessionAttach: record('coreSessionAttach', { status: 'error' as const, error: { kind: 'Timeout' as const, message: 'session.attach: przekroczono czas oczekiwania' } }),
        coreSessionDetach: record('coreSessionDetach', { status: 'error' as const, error: 'invalid args `attachmentId`' as never }),
      }),
      listen: (async () => () => {}) as never,
    });
    expect((await core.configureRunner({ server: 'https://h', deviceToken: 'hive_dev_x', projects: { p1: '/repo' } })).state).toBe('connecting');
    expect(calls.at(-1)).toEqual({ cmd: 'coreRunnerConfigure', args: [{ server: 'https://h', deviceToken: 'hive_dev_x', projects: { p1: '/repo' } }] });
    expect((await core.runnerStatus()).state).toBe('online');

    const err = await core.readTranscript('s').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlatformCommandError);
    expect((err as InstanceType<typeof PlatformCommandError>).kind).toBe('Core');
    expect((err as InstanceType<typeof PlatformCommandError>).reason).toBe('session_not_found');
    expect(errorMessage(err)).toBe('Nie ma takiej sesji');

    const timeout = await core.attach('s', 'control').catch((e: unknown) => e);
    expect(calls.at(-1)).toEqual({ cmd: 'coreSessionAttach', args: ['s', 'control', false] });
    expect((timeout as InstanceType<typeof PlatformCommandError>).kind).toBe('Timeout');
    expect((timeout as InstanceType<typeof PlatformCommandError>).reason).toBeUndefined();

    const framework = await core.detach('a').catch((e: unknown) => e);
    expect(framework).not.toBeInstanceOf(PlatformCommandError);
    expect(errorMessage(framework)).toBe('invalid args `attachmentId`');

    await expect(core.info()).rejects.toThrow('coreInfo');
    expect(runnerStateLabel('revoked').tone).toBe('danger');
    expect(runnerStateLabel('online').label).toMatch(/Połączone/);
  });

  it('describes every command error kind', async () => {
    const { commandErrorMessage, CoreUnavailableError, PlatformCommandError } = await import('./index');
    expect(commandErrorMessage({ kind: 'Network', message: 'HTTP 404' })).toBe('Nie udało się połączyć z serwerem: HTTP 404');
    expect(commandErrorMessage({ kind: 'Protocol', message: 'brak pola runner' })).toContain('Niezgodna wersja Hive5 Core');
    expect(commandErrorMessage({ kind: 'NotAllowed', message: 'Adresu file:… nie można otworzyć' })).toBe('Adresu file:… nie można otworzyć');
    const unavailable = new CoreUnavailableError();
    expect(unavailable).toBeInstanceOf(PlatformCommandError);
    expect(unavailable.kind).toBe('CoreUnavailable');
  });
});

describe('parseJoinUrl (PLQ-477 invite links)', () => {
  it('reads the server address from hive5://join', () => {
    expect(parseJoinUrl(`hive5://join?server=${encodeURIComponent('https://hive.example.com:10000/')}`)).toEqual({ serverUrl: 'https://hive.example.com:10000', inviteToken: null });
    expect(parseJoinUrl(`hive5://join?server=${encodeURIComponent('hive.example.com')}`)).toEqual({ serverUrl: 'https://hive.example.com', inviteToken: null });
  });
  it('reads the invite token from the fragment (PLQ-858)', () => {
    const token = `hive_invite_${'a'.repeat(43)}`;
    expect(parseJoinUrl(inviteJoinLink('https://hive.example.com', token))).toEqual({ serverUrl: 'https://hive.example.com', inviteToken: token });
    expect(parseJoinUrl('hive5://join?server=https%3A%2F%2Fhive.example.com#token=hive_setup_abc')).toEqual({ serverUrl: 'https://hive.example.com', inviteToken: null });
  });
  it('ignores other links and missing or odd servers', () => {
    expect(parseJoinUrl('hive5://auth?code=x')).toBeNull();
    expect(parseJoinUrl('hive5://join')).toBeNull();
    expect(parseJoinUrl('https://evil.example/join?server=x')).toBeNull();
  });
});

describe('parseSetupUrl (PLQ-583 setup links from the server installer)', () => {
  const TOKEN = 'hive_setup_0123456789abcdef0123456789abcdef';
  it('reads the server from the query and the token from the fragment', () => {
    expect(parseSetupUrl(`hive5://setup?server=https%3A%2F%2Fhive.example.com%3A8443#token=${TOKEN}`)).toEqual({ serverUrl: 'https://hive.example.com:8443', token: TOKEN });
    expect(parseSetupUrl(`hive5://setup?server=http://127.0.0.1:3000#token=${TOKEN}`)).toEqual({ serverUrl: 'http://127.0.0.1:3000', token: TOKEN });
  });
  it('ignores other links, a missing server and anything that is not a setup token', () => {
    expect(parseSetupUrl(`hive5://join?server=https%3A%2F%2Fhive.example.com#token=${TOKEN}`)).toBeNull();
    expect(parseSetupUrl(`hive5://setup#token=${TOKEN}`)).toBeNull();
    expect(parseSetupUrl('hive5://setup?server=https%3A%2F%2Fhive.example.com')).toBeNull();
    expect(parseSetupUrl('hive5://setup?server=https%3A%2F%2Fhive.example.com#token=hive_setup_')).toBeNull();
    expect(parseSetupUrl('hive5://setup?server=https%3A%2F%2Fhive.example.com#token=hive_rpt_abcdef')).toBeNull();
    expect(parseSetupUrl(`hive5://setup?server=https%3A%2F%2Fhive.example.com&token=${TOKEN}`)).toBeNull();
    expect(parseJoinUrl(`hive5://setup?server=https%3A%2F%2Fhive.example.com#token=${TOKEN}`)).toBeNull();
  });
});

describe('followAppLocale (PLQ-485 desktop shell language)', () => {
  it('sends the effective language now, on every real change, and again after a failed send', async () => {
    const { followAppLocale } = await import('./index');
    const { getLocalePreference, setLocalePreference } = await import('@/lib/i18n');
    const before = getLocalePreference();
    const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['pl-PL', 'en-US']);
    setLocalePreference('en');
    const sent: string[] = [];
    let fail = false;
    const stop = followAppLocale(async (locale) => {
      sent.push(locale);
      if (fail) throw new Error('shell not ready');
    });
    try {
      expect(sent).toEqual(['en']);
      setLocalePreference('pl');
      setLocalePreference('pl');
      setLocalePreference('en');
      expect(sent).toEqual(['en', 'pl', 'en']);
      fail = true;
      setLocalePreference('system');
      expect(sent).toEqual(['en', 'pl', 'en', 'pl']);
      await new Promise((r) => setTimeout(r, 0));
      fail = false;
      setLocalePreference('pl');
      expect(sent).toEqual(['en', 'pl', 'en', 'pl', 'pl']);
      stop();
      setLocalePreference('en');
      expect(sent).toHaveLength(5);
    } finally {
      stop();
      languages.mockRestore();
      setLocalePreference(before);
    }
  });
});

describe('platform.localServer (PLQ-526)', () => {
  const ok = <T>(data: T) => ({ status: 'ok' as const, data });
  const TOKEN = 'hive_setup_0123456789abcdef0123456789abcdef';

  it('is unavailable in the browser', async () => {
    expect(platform.localServer.available).toBe(false);
    await expect(platform.localServer.status()).resolves.toEqual({ state: 'unavailable' });
    await expect(platform.localServer.start()).resolves.toEqual({ state: 'unavailable' });
    await expect(platform.localServer.stop()).resolves.toEqual({ state: 'unavailable' });
    await expect(platform.localServer.setupToken()).resolves.toBeNull();
  });

  it('passes valid replies through the schema', async () => {
    const { PlatformLocalServer } = await import('./index');
    const running = { state: 'running', url: 'http://127.0.0.1:3001', port: 3001 } as const;
    const server = new PlatformLocalServer(true, {
      commands: async () => ({
        localServerStatus: async () => ok({ state: 'dockerNotRunning' as const, detail: 'Cannot connect to the Docker daemon' }),
        localServerStart: async () => ok(running),
        localServerStop: async () => ok({ state: 'stopped' as const, port: 3001 }),
        localServerSetupToken: async () => ok(TOKEN),
      }),
    });
    expect(await server.status()).toEqual({ state: 'dockerNotRunning', detail: 'Cannot connect to the Docker daemon' });
    expect(await server.start()).toEqual(running);
    expect(await server.stop()).toEqual({ state: 'stopped', port: 3001 });
    expect(await server.setupToken()).toBe(TOKEN);
  });

  it('passes only well-formed progress events to the handler', async () => {
    const { PlatformLocalServer, LOCAL_SERVER_PROGRESS_EVENT } = await import('./index');
    let deliver: (payload: unknown) => void = () => {};
    const events: string[] = [];
    const server = new PlatformLocalServer(true, {
      listen: async (event, handler) => {
        events.push(event);
        deliver = handler as (payload: unknown) => void;
        return () => {};
      },
    });
    const seen: unknown[] = [];
    await server.onProgress((p) => seen.push(p));
    deliver({ step: 'pullingImages', done: 1, total: 2 });
    deliver({ step: 'formatDisk', done: null, total: null });
    deliver({ step: 'preparing', done: -1, total: null });
    expect(events).toEqual([LOCAL_SERVER_PROGRESS_EVENT]);
    expect(seen).toEqual([{ step: 'pullingImages', done: 1, total: 2 }]);
  });

  it('rejects replies of another shape as a protocol error and keeps command errors typed', async () => {
    const { PlatformLocalServer, PlatformCommandError } = await import('./index');
    const server = new PlatformLocalServer(true, {
      commands: async () => ({
        localServerStatus: async () => ok({ state: 'running', url: 'http://evil.example', port: 3000 } as never),
        localServerStart: async () => ({ status: 'error' as const, error: { kind: 'Io' as const, message: 'pull access denied' } }),
        localServerStop: async () => ok({ state: 'sleeping' } as never),
        localServerSetupToken: async () => ok('not-a-setup-token'),
      }),
    });
    for (const call of [() => server.status(), () => server.stop(), () => server.setupToken()]) {
      const err = await call().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlatformCommandError);
      expect((err as InstanceType<typeof PlatformCommandError>).kind).toBe('Protocol');
    }
    const io = await server.start().catch((e: unknown) => e);
    expect((io as InstanceType<typeof PlatformCommandError>).kind).toBe('Io');
    expect(errorMessage(io)).toBe('pull access denied');
  });

  it('accepts a null setup token (server already set up)', async () => {
    const { PlatformLocalServer } = await import('./index');
    const server = new PlatformLocalServer(true, { commands: async () => ({ localServerSetupToken: async () => ok(null) }) });
    expect(await server.setupToken()).toBeNull();
    await expect(server.status()).rejects.toThrow('localServerStatus');
  });

  it('accepts every state the desktop app sends', async () => {
    const { nativeLocalServerStatusSchema } = await import('./index');
    const states = [
      { state: 'dockerMissing' },
      { state: 'composeMissing' },
      { state: 'dockerNotRunning', detail: null },
      { state: 'notSetUp' },
      { state: 'stopped', port: 3000 },
      { state: 'starting', url: 'http://127.0.0.1:3000', port: 3000 },
      { state: 'running', url: 'http://127.0.0.1:3000', port: 3000 },
      { state: 'unhealthy', url: 'http://127.0.0.1:3000', port: 3000, detail: 'The server keeps restarting' },
      { state: 'error', message: 'docker compose ps failed' },
    ];
    for (const s of states) expect(nativeLocalServerStatusSchema.parse(s)).toEqual(s);
  });
});
