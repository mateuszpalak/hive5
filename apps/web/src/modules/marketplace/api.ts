import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { catalogItemDetailResponseSchema, catalogItemsResponseSchema } from '@hive/contracts';
import { api, catalogKeys as mkKeys, useSession } from '@/shell';
import type { InstallationSettings, InstallationView, InstallResult, OrgItemEditable, OrgItemInput, OrgItemKind, OrgItemSummary, PlanStepView, CatalogKind } from './types';

const BASE = '/api/marketplace';

export { catalogKeys as mkKeys } from '@/shell';

export function useItems(kind?: CatalogKind, q?: string) {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.items(org.id, kind, q),
    queryFn: () => api.get(`${BASE}/items`, catalogItemsResponseSchema, { query: { kind, q: q || undefined } }).then((r) => r.items),
    placeholderData: (prev) => prev,
  });
}

export function useItem(kind: string, slug: string, version?: string) {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.item(org.id, kind, slug, version),
    queryFn: () => api.get(`${BASE}/items/${kind}/${slug}`, catalogItemDetailResponseSchema, { query: { version } }).then((r) => r.item),
  });
}

export function usePlan(kind: string, slug: string, version: string | undefined, enabled: boolean) {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.plan(org.id, kind, slug, version),
    queryFn: () => api.get<{ steps: PlanStepView[] }>(`${BASE}/items/${kind}/${slug}/plan`, { query: { version } }).then((r) => r.steps),
    enabled,
    retry: false,
  });
}

export function useInstallations() {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.installations(org.id),
    queryFn: () => api.get<{ installations: InstallationView[] }>(`${BASE}/installations`).then((r) => r.installations),
  });
}

export function useUpdatesCount(): number {
  const { org } = useSession();
  const q = useQuery({
    queryKey: mkKeys.updates(org.id),
    queryFn: () => api.get<{ updates: InstallationView[] }>(`${BASE}/updates`).then((r) => r.updates),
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
    mutationFn: (input: { kind: CatalogKind; slug: string; version?: string }) => api.post<InstallResult>(`${BASE}/installations`, input),
    onSuccess: () => void invalidate(),
  });
}

export function useUpdate() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { kind: CatalogKind; slug: string; version?: string }) =>
      api.post<InstallResult>(`${BASE}/installations/${input.kind}/${input.slug}/update`, input.version ? { version: input.version } : {}),
    onSuccess: () => void invalidate(),
  });
}

export function useUninstall() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { kind: CatalogKind; slug: string; force?: boolean }) =>
      api.delete<{ removed: { kind: CatalogKind; slug: string; version: string }[] }>(`${BASE}/installations/${input.kind}/${input.slug}`, {
        query: { force: input.force ? '1' : undefined },
      }),
    onSuccess: () => void invalidate(),
  });
}

export function usePatchInstallation() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { kind: CatalogKind; slug: string; enabled?: boolean; settings?: Record<string, string | number | boolean | null> }) =>
      api.patch<{ installation: InstallationView }>(`${BASE}/installations/${input.kind}/${input.slug}`, {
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
    queryFn: () => api.get<InstallationSettings>(`${BASE}/installations/${kind}/${slug}/settings`),
    enabled,
  });
}

export function useOrgItems() {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.orgItems(org.id),
    queryFn: () => api.get<{ items: OrgItemSummary[] }>(`${BASE}/org-items`).then((r) => r.items),
  });
}

export function useOrgItem(id: string | undefined) {
  const { org } = useSession();
  return useQuery({
    queryKey: mkKeys.orgItem(org.id, id ?? ''),
    queryFn: () => api.get<{ item: OrgItemEditable }>(`${BASE}/org-items/${id}`).then((r) => r.item),
    enabled: !!id,
  });
}

export function useSaveOrgItem() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id?: string; kind: OrgItemKind; slug?: string; data: OrgItemInput }) =>
      input.id
        ? api.patch<{ item: OrgItemEditable }>(`${BASE}/org-items/${input.id}`, input.data).then((r) => r.item)
        : api.post<{ item: OrgItemEditable }>(`${BASE}/org-items`, { kind: input.kind, ...(input.slug ? { slug: input.slug } : {}), ...input.data }).then((r) => r.item),
    onSuccess: () => void invalidate(),
  });
}

export function usePublishOrgItem() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; notes: string }) => api.post<{ item: OrgItemEditable }>(`${BASE}/org-items/${input.id}/publish`, { notes: input.notes }).then((r) => r.item),
    onSuccess: () => void invalidate(),
  });
}

export function useNewOrgItemVersion() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { kind: OrgItemKind; slug: string; bump: 'patch' | 'minor' | 'major' }) =>
      api.post<{ item: OrgItemEditable }>(`${BASE}/org-items/${input.kind}/${input.slug}/versions`, { bump: input.bump }).then((r) => r.item),
    onSuccess: () => void invalidate(),
  });
}

export function useDeleteOrgItem() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id: string } | { kind: OrgItemKind; slug: string }) =>
      'id' in input ? api.delete<void>(`${BASE}/org-items/${input.id}`) : api.delete<void>(`${BASE}/org-items/${input.kind}/${input.slug}`),
    onSuccess: () => void invalidate(),
  });
}
