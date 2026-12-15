import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

vi.mock('./api', () => ({
  useInstallations: () => ({
    data: [
      { id: 'i1', kind: 'agent', slug: 'a', updateAvailable: true },
      { id: 'i2', kind: 'skill', slug: 'b', updateAvailable: false },
      { id: 'i3', kind: 'skill', slug: 'c', updateAvailable: false },
    ],
  }),
  useItems: () => ({ data: [] }),
  useOrgItems: () => ({ data: [{ id: 'o1' }] }),
}));

const { useMarketplaceViews } = await import('./tabs');
const { validateMarketplaceSearch } = await import('./MarketplacePage');

describe('Marketplace views (PLQ-724)', () => {
  it('counts what is installed, lists the updates as their own view and counts what I made', () => {
    const { result } = renderHook(() => useMarketplaceViews());
    const byId = Object.fromEntries(result.current.map((v) => [v.id, v]));
    expect(byId['installed']?.count).toBe(3);
    expect(byId['updates']?.count).toBe(1);
    expect(byId['updates']?.search).toEqual({ tab: 'updates' });
    expect(byId['mine']?.count).toBe(1);
  });

  it('accepts the updates tab in the URL', () => {
    expect(validateMarketplaceSearch({ tab: 'updates' })).toEqual({ tab: 'updates' });
  });
});
