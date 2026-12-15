import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import type { CatalogItemView } from '@hive/contracts';

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  save: vi.fn(),
  items: [] as Partial<CatalogItemView>[],
}));

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ org: { id: 'org-1' } }),
  useCatalogItems: () => ({ isLoading: false, data: h.items }),
  catalogKeys: { item: (...k: string[]) => ['marketplace', ...k], all: (o: string) => ['marketplace', o] },
  api: { get: h.get, post: h.post },
  queryClient: new QueryClient(),
}));
vi.mock('./api', () => ({ useSaveDoc: () => ({ mutateAsync: h.save }), kKeys: { org: (o: string) => ['knowledge', o] } }));

const { copiedSlugs, projectRuleFromCatalog } = await import('./marketplace-rules');
const { MarketplaceRulesDialog } = await import('./MarketplaceRulesDialog');
const { RuleActions } = await import('./RulesPage');

afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.save.mockReset();
  h.post.mockReset();
});

describe('marketplace rules for a project (PLQ-634)', () => {
  it('copies the guideline text into a project rule that remembers its source', () => {
    const input = projectRuleFromCatalog({ slug: 'TypeScript', name: 'TypeScript', version: '1.0.2', tags: ['ts'], content: '# Use strict' }, 'p1');
    expect(input).toEqual({
      scope: { kind: 'project', projectId: 'p1' },
      type: 'guideline',
      title: 'TypeScript',
      body: '# Use strict',
      tags: ['ts', 'marketplace', 'marketplace:typescript'],
      links: [],
      message: 'Marketplace: TypeScript@1.0.2',
    });
    expect(copiedSlugs([{ tags: input.tags }, { tags: ['other'] }])).toEqual(new Set(['typescript']));
  });

  it('shows the same two actions in both sections, "New" only when allowed', () => {
    const onMarketplace = vi.fn();
    const onNew = vi.fn();
    const { unmount } = render(<RuleActions onMarketplace={onMarketplace} onNew={onNew} />);
    fireEvent.click(screen.getByRole('button', { name: 'Marketplace' }));
    fireEvent.click(screen.getByRole('button', { name: 'Nowa' }));
    expect(onMarketplace).toHaveBeenCalledOnce();
    expect(onNew).toHaveBeenCalledOnce();
    unmount();
    render(<RuleActions onMarketplace={onMarketplace} />);
    expect(screen.queryByRole('button', { name: 'Nowa' })).toBeNull();
  });

  it('adds a marketplace rule to the project and marks rules that are already there', async () => {
    h.items = [
      { slug: 'typescript', name: 'TypeScript', description: 'TS rules', installed: null },
      { slug: 'git-pr', name: 'Git/PR', description: 'PR rules', installed: {} as CatalogItemView['installed'] },
      { slug: 'go', name: 'Go', description: 'Go rules', installed: null },
    ];
    h.get.mockResolvedValue({ item: { slug: 'typescript', name: 'TypeScript', version: '1.0.2', tags: [], content: 'Body' } });
    h.save.mockResolvedValue({ id: 'd1', title: 'TypeScript' });
    render(<MarketplaceRulesDialog open onClose={() => {}} target={{ kind: 'project', projectId: 'p1', projectName: 'Hive', projectRules: [{ tags: ['marketplace', 'marketplace:go'] } as never] }} />);
    expect(screen.getByText('W tym projekcie')).toBeTruthy();
    expect(screen.getByText('Zasada organizacji')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Dodaj .* do projektu/ })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Dodaj TypeScript do projektu' }));
    await waitFor(() => expect(h.save).toHaveBeenCalledOnce());
    expect(h.get).toHaveBeenCalledWith('/api/marketplace/items/guideline/typescript', expect.anything());
    expect(h.save.mock.calls[0]![0]).toMatchObject({ scope: { kind: 'project', projectId: 'p1' }, type: 'guideline', body: 'Body' });
  });

  it('installs a marketplace rule for the whole organization (PLQ-733)', async () => {
    h.items = [
      { slug: 'typescript', name: 'TypeScript', description: 'TS rules', installed: null },
      { slug: 'git-pr', name: 'Git/PR', description: 'PR rules', installed: {} as CatalogItemView['installed'] },
    ];
    h.post.mockResolvedValue({ installation: {}, steps: [] });
    render(<MarketplaceRulesDialog open onClose={() => {}} target={{ kind: 'org' }} />);
    expect(screen.getByText('Zasada organizacji')).toBeTruthy();
    expect(screen.queryByText('W tym projekcie')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj TypeScript do organizacji' }));
    await waitFor(() => expect(h.post).toHaveBeenCalledOnce());
    expect(h.post).toHaveBeenCalledWith('/api/marketplace/installations', { kind: 'guideline', slug: 'typescript' }, expect.anything());
    expect(h.save).not.toHaveBeenCalled();
    expect(h.get).not.toHaveBeenCalled();
  });
});
