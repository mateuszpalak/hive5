import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { platform } from './index';

const device = vi.hoisted(() => {
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: () => Promise.resolve(null) };
  return { file: new Map<string, unknown>(), keyring: new Map<string, string>() };
});

vi.mock('@tauri-apps/plugin-store', () => ({
  load: async () => ({
    get: async (key: string) => device.file.get(key),
    set: async (key: string, value: unknown) => void device.file.set(key, value),
    delete: async (key: string) => device.file.delete(key),
    save: async () => {},
  }),
}));
vi.mock('./commands', async (original) => ({
  ...(await original<typeof import('./commands')>()),
  desktopCommands: async () => ({
    secureGet: async (key: string) => ({ status: 'ok', data: device.keyring.get(key) ?? null }),
    secureSet: async (key: string, value: string) => ({ status: 'ok', data: void device.keyring.set(key, value) }),
    secureDelete: async (key: string) => ({ status: 'ok', data: void device.keyring.delete(key) }),
  }),
}));

const TOKEN = 'hive_token-of-the-first-server';
const stored = () => device.keyring.get('session.token') ?? device.file.get('session.token') ?? null;

async function signedInDesktop() {
  expect(platform.isNative).toBe(true);
  await platform.setServerUrl('https://one.example');
  await platform.setToken(TOKEN);
  expect(stored()).toBe(TOKEN);
}

beforeEach(() => {
  device.file.clear();
  device.keyring.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});
afterAll(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe('session token of the desktop app (PLQ-890)', () => {
  it.each(['https://two.example', 'http://one.example', 'https://one.example:8443', ''])('is dropped when the server changes to "%s"', async (url) => {
    await signedInDesktop();
    await platform.setServerUrl(url);
    expect(platform.token()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('is kept when the same server is saved again', async () => {
    await signedInDesktop();
    await platform.setServerUrl('https://one.example/');
    expect(platform.token()).toBe(TOKEN);
    expect(stored()).toBe(TOKEN);
  });

  const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));

  it('is dropped when the server says the session is over', async () => {
    await signedInDesktop();
    answer(401, { error: { code: 'unauthorized', message: 'Sign-in required' } });
    await expect(api.get('/api/me')).rejects.toMatchObject({ status: 401 });
    expect(platform.token()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('is kept on a 401 that is not from Hive5 or is about something else', async () => {
    await signedInDesktop();
    for (const body of ['proxy login', { error: { code: 'invalid_credentials', message: 'Wrong e-mail or password' } }]) {
      answer(401, body);
      await expect(api.get('/api/me')).rejects.toMatchObject({ status: 401 });
    }
    expect(platform.token()).toBe(TOKEN);
  });

  it('a late 401 of an old token does not remove the token of a new sign-in', async () => {
    await signedInDesktop();
    await platform.setToken('hive_new');
    await platform.forgetToken(TOKEN);
    expect(platform.token()).toBe('hive_new');
    expect(stored()).toBe('hive_new');
  });
});
