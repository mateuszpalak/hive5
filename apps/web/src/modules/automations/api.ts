import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { JsonObject, ProjectReposResponse } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import type { AutomationDef, AutomationInput, AutomationOptions, AutomationRunRecord, IntegrationSummary, PollState, SchedulePreset } from './types';

export const automationKeys = {
  all: (orgId: string) => ['automations', orgId] as const,
  list: (orgId: string) => ['automations', orgId, 'list'] as const,
  detail: (orgId: string, id: string) => ['automations', orgId, 'detail', id] as const,
  runs: (orgId: string, id: string) => ['automations', orgId, 'runs', id] as const,
  options: (orgId: string) => ['automations', orgId, 'options'] as const,
  integrations: (orgId: string) => ['automations', orgId, 'integrations'] as const,
  repos: (orgId: string) => ['automations', orgId, 'repos'] as const,
};

export function useAutomations() {
  const { org } = useSession();
  return useQuery({
    queryKey: automationKeys.list(org.id),
    queryFn: async () => (await api.get<{ automations: AutomationDef[] }>('/api/automations')).automations,
  });
}

export function useAutomation(id: string) {
  const { org } = useSession();
  return useQuery({
    queryKey: automationKeys.detail(org.id, id),
    queryFn: async () => (await api.get<{ automation: AutomationDef }>(`/api/automations/${id}`)).automation,
  });
}

export function useRuns(id: string, limit = 50) {
  const { org } = useSession();
  return useQuery({
    queryKey: [...automationKeys.runs(org.id, id), limit],
    queryFn: async () => (await api.get<{ runs: AutomationRunRecord[] }>(`/api/automations/${id}/runs`, { query: { limit } })).runs,
  });
}

export function useOptions() {
  const { org } = useSession();
  return useQuery({
    queryKey: automationKeys.options(org.id),
    queryFn: () => api.get<AutomationOptions>('/api/automations/options'),
    staleTime: 60_000,
  });
}

export function useSchedulePreview(input: { preset: SchedulePreset; cron?: string; timezone?: string } | null) {
  const { org } = useSession();
  return useQuery({
    queryKey: ['automations', org.id, 'schedule-preview', input],
    queryFn: () => api.post<{ cron: string; nextRuns: string[]; error: string | null }>('/api/automations/schedule-preview', input),
    enabled: input !== null,
    staleTime: 30_000,
  });
}

function useInvalidate() {
  const qc = useQueryClient();
  const { org } = useSession();
  return () => qc.invalidateQueries({ queryKey: automationKeys.all(org.id) });
}

export function useSaveAutomation() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, input }: { id?: string | undefined; input: AutomationInput | Partial<AutomationInput> }) =>
      id ? (await api.patch<{ automation: AutomationDef }>(`/api/automations/${id}`, input)).automation : (await api.post<{ automation: AutomationDef }>('/api/automations', input)).automation,
    onSuccess: () => void invalidate(),
  });
}

export function useDeleteAutomation() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/api/automations/${id}`),
    onSuccess: () => void invalidate(),
  });
}

export function useRunNow() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, payload }: { id: string; payload?: JsonObject }) => api.post<{ runId: string }>(`/api/automations/${id}/run`, payload ? { payload } : {}),
    onSuccess: () => void invalidate(),
  });
}

/** PLQ-451: every repository of the org's projects (GET /api/repos), refreshed on changes */
export function useOrgRepos(enabled = true) {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('project.repos.updated', () => void qc.invalidateQueries({ queryKey: automationKeys.repos(org.id) }), enabled);
  return useQuery({
    queryKey: automationKeys.repos(org.id),
    queryFn: async () => (await api.get<ProjectReposResponse>('/api/repos')).repos,
    enabled,
  });
}

export function useIntegrations(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: automationKeys.integrations(org.id),
    queryFn: async () => (await api.get<{ integrations: IntegrationSummary[] }>('/api/automations/integrations')).integrations,
    enabled,
  });
}

export function useSaveIntegration() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ slug, enabled, settings }: { slug: string; enabled?: boolean; settings?: Record<string, unknown> }) =>
      (await api.put<{ integration: IntegrationSummary }>(`/api/automations/integrations/${slug}`, { ...(enabled !== undefined ? { enabled } : {}), ...(settings ? { settings } : {}) })).integration,
    onSuccess: () => void invalidate(),
  });
}

export function useTestIntegration() {
  return useMutation({
    mutationFn: ({ slug, settings }: { slug: string; settings?: Record<string, unknown> }) =>
      api.post<{ ok: boolean; message: string }>(`/api/automations/integrations/${slug}/test`, settings ? { settings } : {}),
  });
}

export function useRemoveIntegration() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (slug: string) => api.delete(`/api/automations/integrations/${slug}`),
    onSuccess: () => void invalidate(),
  });
}

/** Poll trigger state of an automation (null for other triggers). */
export function useAutomationPoll(id: string, enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: [...automationKeys.detail(org.id, id), 'poll'],
    queryFn: async () => (await api.get<{ poll: PollState | null }>(`/api/automations/${id}`)).poll,
    enabled,
  });
}

export function usePollAutomationNow() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api.post<{ ok: boolean; fired: number; skipped: number; error: string | null }>(`/api/automations/${id}/poll`, {}),
    onSuccess: () => void invalidate(),
  });
}

/** Integration-wide polling (works without a public webhook URL). */
export function useSetPolling() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ slug, enabled, intervalSeconds }: { slug: string; enabled: boolean; intervalSeconds?: number }) =>
      (await api.put<{ integration: IntegrationSummary }>(`/api/automations/integrations/${slug}/polling`, { enabled, ...(intervalSeconds ? { intervalSeconds } : {}) })).integration,
    onSuccess: () => void invalidate(),
  });
}

export function usePollIntegrationNow() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (slug: string) =>
      api.post<{ results: { ok: boolean; fired: number; skipped: number; error: string | null }[]; integration: IntegrationSummary }>(`/api/automations/integrations/${slug}/poll`, {}),
    onSuccess: () => void invalidate(),
  });
}
