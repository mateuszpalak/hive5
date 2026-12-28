import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ appUpdateMethod: vi.fn() }));

vi.mock('@tauri-apps/plugin-store', () => ({ load: async () => ({ get: async () => undefined, set: async () => {}, delete: async () => true, save: async () => {} }) }));
vi.mock('./commands', async (original) => ({
  ...(await original<typeof import('./commands')>()),
  desktopCommands: async () => ({
    appUpdateMethod: h.appUpdateMethod,
    secureGet: async () => ({ status: 'ok', data: null }),
    setLocale: async () => ({ status: 'ok', data: null }),
  }),
}));

async function startedDesktop() {
  const { platform } = await import('./index');
  expect(platform.kind).toBe('desktop');
  await platform.init();
  return platform;
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: () => Promise.resolve(null) });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('how this install is updated (PLQ-500, D198)', () => {
  it('is known once the app has started', async () => {
    h.appUpdateMethod.mockResolvedValue({ status: 'ok', data: 'pacman' });
    expect((await startedDesktop()).updateMethod).toBe('pacman');
  });

  it('stays in-app when the shell cannot tell, and the app still starts', async () => {
    h.appUpdateMethod.mockRejectedValue(new Error('no such command'));
    expect((await startedDesktop()).updateMethod).toBe('inApp');
  });
});
