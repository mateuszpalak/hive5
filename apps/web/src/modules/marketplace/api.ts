import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, catalogKeys as mkKeys, useSession } from '@/shell';
import type { CatalogItemView, CatalogKind, OrgItemInput, OrgItemKind } from './types';
import {
  catalogItemResponseSchema,
  catalogItemsResponseSchema,
  marketplaceInstallationSettingsSchema,
  marketplaceInstallationsResponseSchema,
  marketplaceInstallResultSchema,
  marketplaceOrgItemResponseSchema,
  marketplaceOrgItemsResponseSchema,
  marketplacePlanResponseSchema,
  marketplaceUninstallResultSchema,
  marketplaceUpdatesResponseSchema,
} from '@hive/contracts';

const BASE = '/api/marketplace';

export { catalogKeys as mkKeys } from '@/shell';

export function useItems(kind?: CatalogKind, q?: string) {
  const { org } = useSession();
  const qc = useQueryClient();
  return useQuery({
    queryKey: mkKeys.items(org.id, kind, q),
    queryFn: () => api.get(`${BASE}/items`, catalogItemsResponseSchema, { query: { kind, q: q || undefined } }).then((r) => r.items),
    placeholderData: (prev, prevQuery) => {
      const everyKind = qc.getQueryData<CatalogItemView[]>(mkKeys.items(org.id, undefined, q));
      if (kind && everyKind) return everyKind.filter((item) => item.kind === kind);
      return prevQuery?.queryKey.includes(kind ?? 'all') ? prev : undefined;
    },
  });
}

export function useItem(kind: string, slug: string, version?: string) {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.item(org.id, kind, slug, version),
    queryFn: () => api.get(`${BASE}/items/${kind}/${slug}`, catalogItemResponseSchema, { query: { version } }).then((r) => r.item),
  });
}

export function usePlan(kind: string, slug: string, version: string | undefined, enabled: boolean) {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.plan(org.id, kind, slug, version),
    queryFn: () => api.get(`${BASE}/items/${kind}/${slug}/plan`, marketplacePlanResponseSchema, { query: { version } }).then((r) => r.steps),
    enabled,
    retry: false,
  });
}

export function useInstallations() {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.installations(org.id),
    queryFn: () => api.get(`${BASE}/installations`, marketplaceInstallationsResponseSchema).then((r) => r.installations),
  });
}

export function useUpdatesCount(): number {
  const { org } = useSession();
  const q = useQuery({
    queryKey: mkKeys.updates(org.id),
    queryFn: () => api.get(`${BASE}/updates`, marketplaceUpdatesResponseSchema).then((r) => r.updates),
    staleTime: 5 * 60_000,
  });
  return q.data?.length ?? 0;
}

function useInvalidate() {
  const qc = useQueryClient();
  const { org } = useSession();
  return () => qc.invalidateQueries({ queryKey: mkKeys.all(org.id) });
}

export function useInstall() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { kind: CatalogKind; slug: string; version?: string }) => api.post(`${BASE}/installations`, input, marketplaceInstallResultSchema),
    onSuccess: () => void invalidate(),
  });
}

export function useUpdate() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { kind: CatalogKind; slug: string; version?: string }) =>
      api.post(`${BASE}/installations/${input.kind}/${input.slug}/update`, input.version ? { version: input.version } : {}, marketplaceInstallResultSchema),
    onSuccess: () => void invalidate(),
  });
}

export function useUninstall() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { kind: CatalogKind; slug: string; force?: boolean }) =>
      api.delete(`${BASE}/installations/${input.kind}/${input.slug}`, marketplaceUninstallResultSchema, {
        query: { force: input.force ? '1' : undefined },
      }),
    onSuccess: () => void invalidate(),
  });
}

export function usePatchInstallation() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { kind: CatalogKind; slug: string; enabled?: boolean; settings?: Record<string, string | number | boolean | null> }) =>
      api.patch(`${BASE}/installations/${input.kind}/${input.slug}`, {
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.settings ? { settings: input.settings } : {}),
      }),
    onSuccess: () => void invalidate(),
  });
}

export function useInstallationSettings(kind: CatalogKind, slug: string, enabled: boolean) {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.settings(org.id, kind, slug),
    queryFn: () => api.get(`${BASE}/installations/${kind}/${slug}/settings`, marketplaceInstallationSettingsSchema),
    enabled,
  });
}

export function useOrgItems() {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.orgItems(org.id),
    queryFn: () => api.get(`${BASE}/org-items`, marketplaceOrgItemsResponseSchema).then((r) => r.items),
  });
}

export function useOrgItem(id: string | undefined) {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.orgItem(org.id, id ?? ''),
    queryFn: () => api.get(`${BASE}/org-items/${id}`, marketplaceOrgItemResponseSchema).then((r) => r.item),
    enabled: !!id,
  });
}

export function useSaveOrgItem() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id?: string; kind: OrgItemKind; slug?: string; data: OrgItemInput }) =>
      input.id
        ? api.patch(`${BASE}/org-items/${input.id}`, input.data, marketplaceOrgItemResponseSchema).then((r) => r.item)
        : api.post(`${BASE}/org-items`, { kind: input.kind, ...(input.slug ? { slug: input.slug } : {}), ...input.data }, marketplaceOrgItemResponseSchema).then((r) => r.item),
    onSuccess: () => void invalidate(),
  });
}

export function usePublishOrgItem() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; notes: string }) => api.post(`${BASE}/org-items/${input.id}/publish`, { notes: input.notes }, marketplaceOrgItemResponseSchema).then((r) => r.item),
    onSuccess: () => void invalidate(),
  });
}

export function useNewOrgItemVersion() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { kind: OrgItemKind; slug: string; bump: 'patch' | 'minor' | 'major' }) =>
      api.post(`${BASE}/org-items/${input.kind}/${input.slug}/versions`, { bump: input.bump }, marketplaceOrgItemResponseSchema).then((r) => r.item),
    onSuccess: () => void invalidate(),
  });
}

export function useDeleteOrgItem() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id: string } | { kind: OrgItemKind; slug: string }) =>
      'id' in input ? api.delete(`${BASE}/org-items/${input.id}`) : api.delete(`${BASE}/org-items/${input.kind}/${input.slug}`),
    onSuccess: () => void invalidate(),
  });
}
