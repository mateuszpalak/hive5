import { describe, expect, it, vi } from 'vitest';
import { isTauri, normalizeServerUrl, platform } from './index';

describe('platform adapter (browser)', () => {
  it('detects the browser and uses same-origin URLs', () => {
    expect(isTauri()).toBe(false);
    expect(platform.kind).toBe('web');
    expect(platform.serverUrl()).toBe('');
    expect(platform.needsServerSetup()).toBe(false);
    expect(platform.wsUrl()).toMatch(/^ws:\/\/[^/]+\/ws$/);
  });

  it('normalizes server URLs', () => {
    expect(normalizeServerUrl('minipc.example.ts.net:10000')).toBe('https://minipc.example.ts.net:10000');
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

  it('calls the desktop commands and maps daemon errors', async () => {
    const { PlatformCore, CoreCallError, runnerStateLabel } = await import('./index');
    const calls: { cmd: string; args: unknown }[] = [];
    const core = new PlatformCore(true, {
      invoke: (async (cmd: string, args?: Record<string, unknown>) => {
        calls.push({ cmd, args });
        if (cmd === 'core_call' && args?.['method'] === 'session.get') throw { code: -32001, message: 'Nie ma takiej sesji', data: { reason: 'session_not_found' } };
        if (cmd === 'core_runner_configure') return { runner: { state: 'connecting' } };
        if (cmd === 'core_call') return { runner: { state: 'online' } };
        return null;
      }) as never,
      listen: (async () => () => {}) as never,
    });
    expect((await core.configureRunner({ server: 'https://h', deviceToken: 'hive_dev_x', projects: { p1: '/repo' } })).state).toBe('connecting');
    expect(calls.at(-1)).toEqual({ cmd: 'core_runner_configure', args: { input: { server: 'https://h', deviceToken: 'hive_dev_x', projects: { p1: '/repo' } } } });
    expect((await core.runnerStatus()).state).toBe('online');
    const err = await core.call('session.get', { sessionId: 's' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreCallError);
    expect((err as InstanceType<typeof CoreCallError>).reason).toBe('session_not_found');
    expect(runnerStateLabel('revoked').tone).toBe('danger');
    expect(runnerStateLabel('online').label).toMatch(/Połączone/);
  });
});
