import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { API_CONTRACT_REVISION, SERVER_CAPABILITIES } from '@hive/contracts';

const h = vi.hoisted(() => ({ health: { ok: true, version: '1.4.0' } as Record<string, unknown>, desktop: false, updateMethod: 'inApp' }));

vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: { get: vi.fn(async () => h.health) } }));
vi.mock('@/platform', () => ({
  platform: {
    get kind() {
      return h.desktop ? 'desktop' : 'web';
    },
    get isNative() {
      return h.desktop;
    },
    get updateMethod() {
      return h.updateMethod;
    },
    checkForUpdate: vi.fn(async () => null),
  },
}));

import { serverContract } from '@/lib/server-contract';
import { contractBannerText, ServerContractBanner } from './ServerContractBanner';

const wrap = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ServerContractBanner />
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  serverContract.reset();
  h.desktop = false;
  h.updateMethod = 'inApp';
});

describe('ServerContractBanner (PLQ-421)', () => {
  it('an older server (health without the contract): asks for a server update and says features may fail', async () => {
    h.health = { ok: true, version: '1.4.0' };
    wrap();
    const banner = await screen.findByTestId('contract-banner');
    expect(banner.dataset['contract']).toBe('server-outdated');
    expect(banner.textContent).toContain(`Serwer wymaga aktualizacji (wersja 0, potrzebna ${API_CONTRACT_REVISION})`);
    expect(banner.textContent).toContain('Poproś administratora o aktualizację serwera Hive5');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a newer server: „Zaktualizuj aplikację” with the updater on desktop, a reload in the browser', async () => {
    h.health = { ok: true, version: '9.0.0', contractRevision: API_CONTRACT_REVISION + 1, capabilities: [...SERVER_CAPABILITIES] };
    h.desktop = true;
    wrap();
    const banner = await screen.findByTestId('contract-banner');
    expect(banner.dataset['contract']).toBe('client-outdated');
    expect(screen.getByRole('button', { name: 'Zaktualizuj aplikację' })).toBeTruthy();
    cleanup();
    h.desktop = false;
    wrap();
    expect(await screen.findByRole('button', { name: 'Odśwież stronę' })).toBeTruthy();
  });

  it('a newer server and a pacman install: how to update it, no update button', async () => {
    h.health = { ok: true, version: '9.0.0', contractRevision: API_CONTRACT_REVISION + 1, capabilities: [...SERVER_CAPABILITIES] };
    h.desktop = true;
    h.updateMethod = 'pacman';
    wrap();
    const banner = await screen.findByTestId('contract-banner');
    expect(banner.textContent).toContain('Zaktualizuj ją przez pacmana');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('nothing when the revisions match; disappears once a reconnect reports a matching server', async () => {
    h.health = { ok: true, version: '1.4.0' };
    wrap();
    await screen.findByTestId('contract-banner');
    act(() => serverContract.announce({ contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] }));
    expect(screen.queryByTestId('contract-banner')).toBeNull();
  });

  it('lists what does not work when the server reports its capabilities', () => {
    const text = contractBannerText(
      { contract: { revision: 0, capabilities: new Set(['dm-tabs']) }, compatibility: { status: 'server-outdated', server: 0, required: 1 }, missing: ['herdr', 'limit-pause'] },
      { desktop: false, native: false },
    );
    expect(text).toBe('Nie działają: integracja z herdr zapisana na serwerze, pauza agentów przy limicie. Poproś administratora o aktualizację serwera Hive5.');
  });
});
