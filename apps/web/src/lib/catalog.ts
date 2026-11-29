import { useQuery } from '@tanstack/react-query';
import type { CatalogItemDetail, CatalogItemView, CatalogKind } from '@hive/contracts';
import { api } from './api';
import { catalogKeys } from './catalog-keys';
import { useSession } from '../app/session';

/**
 * Reading the catalog (/api/marketplace): the marketplace module and the agents module's „Nowy agent”
 * gallery share these query keys, so both see one cache. Installing and org items stay in the
 * marketplace module.
 */
const BASE = '/api/marketplace';

export function useCatalogItems(kind?: CatalogKind, q?: string) {
  const { org } = useSession();
  return useQuery({
    queryKey: catalogKeys.items(org.id, kind, q),
    queryFn: () => api.get<{ items: CatalogItemView[] }>(`${BASE}/items`, { query: { kind, q: q || undefined } }).then((r) => r.items),
    placeholderData: (prev) => prev,
  });
}

export function useCatalogItem(kind: string, slug: string, version?: string) {
  const { org } = useSession();
  return useQuery({
    queryKey: catalogKeys.item(org.id, kind, slug, version),
    queryFn: () => api.get<{ item: CatalogItemDetail }>(`${BASE}/items/${kind}/${slug}`, { query: { version } }).then((r) => r.item),
  });
}
