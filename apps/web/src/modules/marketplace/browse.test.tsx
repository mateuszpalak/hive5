import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

let search: { tab?: string; q?: string } = {};
vi.mock('@tanstack/react-router', () => ({
  useSearch: () => search,
  useNavigate: () => vi.fn(),
  Link: ({ children, to, search: s }: { children: React.ReactNode; to: string; search?: { tab?: string } }) => <a href={s?.tab ? `${to}?tab=${s.tab}` : to}>{children}</a>,
}));
vi.mock('./permissions', async () => ({ ...(await vi.importActual<object>('./permissions')), useMarketplaceActor: () => ({ role: 'admin', userId: 'me' }) }));

const item = (kind: string, n: number) => ({
  kind,
  slug: `${kind}-${n}`,
  name: `Lampa ${kind} ${n}`,
  description: 'Opis',
  author: 'Hive5',
  icon: null,
  tags: [],
  latestVersion: '1.0.0',
  versions: ['1.0.0'],
  source: 'builtin',
  installed: null,
  updateAvailable: false,
  installable: true,
});
const catalog = [1, 2, 3, 4, 5].flatMap((n) => [item('skill', n), item('workflow', n)]);
vi.mock('./api', async () => ({
  ...(await vi.importActual<object>('./api')),
  useItems: (kind?: string) => ({ data: catalog.filter((i) => !kind || i.kind === kind) }),
  useInstallations: () => ({ data: [] }),
  useOrgItems: () => ({ data: [] }),
}));

const { ITEMS_PER_KIND, MarketplacePage } = await import('./MarketplacePage');

const cards = () => screen.getAllByTestId('marketplace-card');

afterEach(() => {
  cleanup();
  search = {};
});

describe('Marketplace browsing (PLQ-946)', () => {
  it('shows three items of each category on All, as rows on a phone, with the link to the rest', () => {
    render(<MarketplacePage />);
    expect(ITEMS_PER_KIND).toBe(3);
    expect(cards()).toHaveLength(2 * ITEMS_PER_KIND);
    expect(cards()[0]!.className).toContain('max-sm:grid');
    const rest = within(document.querySelector('section')!).getByRole('link', { name: /\(5\)/ });
    expect(rest.getAttribute('href')).toBe('/marketplace?tab=skill');
  });

  it('shows everything, as cards, in a category', () => {
    search = { tab: 'skill' };
    render(<MarketplacePage />);
    expect(cards()).toHaveLength(5);
    expect(cards()[0]!.className).not.toContain('max-sm:grid');
  });

  it('shows everything in search results', () => {
    search = { q: 'Lampa' };
    render(<MarketplacePage />);
    expect(cards()).toHaveLength(10);
  });
});
