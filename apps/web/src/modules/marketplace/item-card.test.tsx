import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { CatalogItemView } from './types';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, params: _params, ...rest }: { children: React.ReactNode; to: string; params?: unknown } & Record<string, unknown>) => (
    <a {...rest} href={to}>
      {children}
    </a>
  ),
}));
vi.mock('./permissions', async () => ({ ...(await vi.importActual<object>('./permissions')), useMarketplaceActor: () => ({ role: 'admin', userId: 'me' }) }));

const { ItemCard } = await import('./ItemCard');

const item = (over: Partial<CatalogItemView> = {}): CatalogItemView => ({
  kind: 'skill',
  slug: 'x',
  name: 'Przegląd kodu',
  description: 'Sprawdza zmiany',
  author: 'Hive5',
  icon: null,
  category: 'general',
  tags: ['github'],
  latestVersion: '1.4.0',
  versions: ['1.4.0'],
  source: 'builtin',
  installed: null,
  updateAvailable: false,
  installable: true,
  codeAvailable: null,
  ...over,
});

const card = (over: Partial<CatalogItemView> = {}, showKind = false) => {
  render(<ItemCard item={item(over)} showKind={showKind} />);
  return screen.getByTestId('marketplace-card').textContent;
};

const installed = (enabled: boolean) => ({ enabled }) as unknown as CatalogItemView['installed'];

afterEach(cleanup);

describe('Marketplace card (PLQ-856)', () => {
  it('shows only the name, the description and the action for a Hive5 item', () => {
    expect(card()).toBe('Przegląd koduZainstalujSprawdza zmiany');
  });

  it('names a publisher other than Hive5', () => {
    expect(card({ author: 'Acme' })).toContain('Acme');
  });

  it('marks an organization item even when it says it comes from Hive5', () => {
    expect(card({ source: 'org' })).toContain('Organizacja');
  });

  it('says in words that an installed item is off', () => {
    expect(card({ installed: installed(true) })).toContain('Zainstalowano');
    cleanup();
    expect(card({ installed: installed(false) })).toContain('Zainstalowano, wyłączone');
  });

  it('keeps the update with its version, also for an item that is off', () => {
    const text = card({ installed: installed(false), updateAvailable: true });
    expect(text).toContain('Aktualizuj do 1.4.0');
    expect(text).toContain('Wyłączony');
  });
});
