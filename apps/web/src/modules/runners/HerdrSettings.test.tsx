import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Device } from '@hive/contracts';
import type { LocalHerdrStatus } from '@/shell';

const herdrStatus = vi.fn();
const configureHerdr = vi.fn();
const patch = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useServerCapability: (await import('@/lib/server-contract')).useServerCapability,
  api: { patch: (...a: unknown[]) => patch(...a) },
  useSession: () => ({ org: { id: 'org-1' }, user: { id: 'u1' } }),
  useWsEvent: vi.fn(),
  platform: { core: { available: true, herdrStatus: () => herdrStatus(), configureHerdr: (s: unknown) => configureHerdr(s) } },
}));

import { serverContract } from '@/lib/server-contract';
import { herdrDiagnosis, HerdrToggles, serverStoresHerdr } from './HerdrSettings';

const on = { export: true, import: true };
const base: LocalHerdrStatus = { settings: on, available: true, probes: [], exportTarget: null, searched: [], exported: 0, imported: 0, lastError: null };

const device = (herdr: Device['herdr']): Device =>
  ({
    id: 'd1',
    name: 'MacBook',
    ownerId: 'u1',
    ownerName: null,
    os: 'macos',
    runnerVersion: '0.2.0',
    online: true,
    lastSeenAt: null,
    createdAt: '',
    sharedWith: [],
    myDevice: true,
    ...(herdr ? { herdr } : {}),
  }) as unknown as Device;

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  herdrStatus.mockReset();
  configureHerdr.mockReset();
  patch.mockReset();
  serverContract.reset();
});

describe('serverStoresHerdr (PLQ-421)', () => {
  it('trusts the capability and falls back to the device payload on servers that do not report it', () => {
    expect(serverStoresHerdr(true, { herdr: undefined })).toBe(true);
    expect(serverStoresHerdr(false, { herdr: { export: false, import: false } })).toBe(false);
    expect(serverStoresHerdr(null, { herdr: { export: false, import: false } })).toBe(true);
    expect(serverStoresHerdr(null, { herdr: undefined })).toBe(false);
  });
});

describe('herdrDiagnosis', () => {
  it('names the herdr core it found, its version and the counts', () => {
    const d = herdrDiagnosis(
      { ...base, probes: [{ name: 'hc', flavor: 'core', socket: '/Users/ala/.local/state/herdr-core/default/default.sock', ok: true, version: '0.1.22', error: null }], exported: 2, imported: 5 },
      false,
    );
    expect(d).toEqual({ tone: 'ok', text: 'herdr core 0.1.22 · ~/.local/state/herdr-core/default/default.sock · w herdr: 2 · z herdr: 5' });
  });

  it('lists where it looked when nothing was found', () => {
    const d = herdrDiagnosis({ ...base, searched: ['/Users/ala/.local/state/herdr-core/default/default.sock', '/Users/ala/.config/herdr/herdr.sock'], lastError: 'x' }, false);
    expect(d?.tone).toBe('warn');
    expect(d?.text).toBe('Nie znaleziono herdr (szukano: ~/.local/state/herdr-core/default/default.sock, ~/.config/herdr/herdr.sock). Uruchom aplikację Herdr.');
  });

  it('explains an unanswered socket, an old sidecar and the switches being off', () => {
    expect(herdrDiagnosis({ ...base, probes: [{ name: 'hc', flavor: 'core', socket: '/s.sock', ok: false, version: null, error: 'herdr niedostępny' }] }, false)?.text).toContain(
      'herdr nie odpowiada (/s.sock): herdr niedostępny',
    );
    // a hive5-core from before herdr core support reports no probes
    const old: LocalHerdrStatus = { ...base, probes: null };
    expect(herdrDiagnosis(old, false)?.text).toContain('zaktualizuj aplikację Hive5');
    expect(herdrDiagnosis(undefined, true)?.text).toContain('zaktualizuj aplikację Hive5');
    expect(herdrDiagnosis({ ...base, settings: { export: false, import: false } }, false)).toBeNull();
  });
});

describe('HerdrToggles', () => {
  it('on an older server: says so and saves the switches on this computer', async () => {
    herdrStatus.mockResolvedValue({ ...base, settings: { export: false, import: false } });
    configureHerdr.mockResolvedValue({ ...base, settings: { export: true, import: false } });
    wrap(<HerdrToggles device={device(undefined)} here />);
    expect(screen.getByRole('note').textContent).toContain('zaktualizuj serwer');
    const sw = await screen.findByRole('switch', { name: 'Pokaż sesje w herdr' });
    await waitFor(() => expect((sw as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(sw);
    await waitFor(() => expect(configureHerdr).toHaveBeenCalledWith({ export: true, import: false }));
    expect(patch).not.toHaveBeenCalled();
  });

  it('on a current server: saves to the server and shows what this computer found', async () => {
    herdrStatus.mockResolvedValue({ ...base, probes: [{ name: 'hc', flavor: 'core', socket: '/Users/ala/.local/state/herdr-core/default/default.sock', ok: true, version: '0.1.22', error: null }] });
    patch.mockResolvedValue({ device: device({ export: true, import: false }) });
    wrap(<HerdrToggles device={device({ export: true, import: true })} here />);
    expect(screen.queryByRole('note')).toBeNull();
    expect((await screen.findByTestId('herdr-diagnosis')).textContent).toContain('herdr core 0.1.22');
    fireEvent.click(screen.getByRole('switch', { name: 'Pokaż sesje z herdr' }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/api/runners/devices/d1', { herdr: { export: true, import: false } }));
    expect(configureHerdr).not.toHaveBeenCalled();
  });

  it('a server without the herdr capability: the note, even if the device payload has herdr', async () => {
    serverContract.announce({ contractRevision: 1, capabilities: ['dm-tabs'] });
    herdrStatus.mockResolvedValue({ ...base, settings: { export: false, import: false } });
    wrap(<HerdrToggles device={device({ export: false, import: false })} here />);
    expect(screen.getByRole('note').textContent).toContain('zaktualizuj serwer');
  });

  it('another device on an older server: switches stay off and disabled', () => {
    wrap(<HerdrToggles device={device(undefined)} here={false} />);
    expect((screen.getByRole('switch', { name: 'Pokaż sesje w herdr' }) as HTMLButtonElement).disabled).toBe(true);
    expect(herdrStatus).not.toHaveBeenCalled();
  });
});
