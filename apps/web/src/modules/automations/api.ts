import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  automationDetailResponseSchema,
  automationIntegrationPollSchema,
  automationIntegrationResponseSchema,
  automationIntegrationsResponseSchema,
  automationIntegrationTestSchema,
  automationOptionsSchema,
  automationPollOutcomeSchema,
  projectReposResponseSchema,
  automationResponseSchema,
  automationRunsResponseSchema,
  automationRunStartedSchema,
  automationSchedulePreviewSchema,
  automationsResponseSchema,
  type JsonObject,
} from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { withEventLabels } from './trigger-events';
import type { AutomationInput, SchedulePreset } from './types';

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
    queryFn: async () => (await api.get('/api/automations', automationsResponseSchema)).automations,
  });
}

export function useAutomation(id: string) {
  const { org } = useSession();
  return useQuery({
    queryKey: automationKeys.detail(org.id, id),
    queryFn: async () => (await api.get(`/api/automations/${id}`, automationDetailResponseSchema)).automation,
  });
}

export function useRuns(id: string, limit = 50) {
  const { org } = useSession();
  return useQuery({
    queryKey: [...automationKeys.runs(org.id, id), limit],
    queryFn: async () => (await api.get(`/api/automations/${id}/runs`, automationRunsResponseSchema, { query: { limit } })).runs,
  });
}

export function useOptions() {
  const { org } = useSession();
  return useQuery({
    queryKey: automationKeys.options(org.id),
    queryFn: () => api.get('/api/automations/options', automationOptionsSchema),
    select: (options) => withEventLabels(options),
    staleTime: 60_000,
  });
}

export function useSchedulePreview(input: { preset: SchedulePreset; cron?: string; timezone?: string } | null) {
  const { org } = useSession();
  return useQuery({
    queryKey: ['automations', org.id, 'schedule-preview', input],
    queryFn: () => api.post('/api/automations/schedule-preview', input, automationSchedulePreviewSchema),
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
      id ? (await api.patch(`/api/automations/${id}`, input, automationResponseSchema)).automation : (await api.post('/api/automations', input, automationResponseSchema)).automation,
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
    mutationFn: ({ id, payload }: { id: string; payload?: JsonObject }) => api.post(`/api/automations/${id}/run`, payload ? { payload } : {}, automationRunStartedSchema),
    onSuccess: () => void invalidate(),
  });
}

export function useOrgRepos(enabled = true) {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('project.repos.updated', () => void qc.invalidateQueries({ queryKey: automationKeys.repos(org.id) }), enabled);
  return useQuery({
    queryKey: automationKeys.repos(org.id),
    queryFn: async () => (await api.get('/api/repos', projectReposResponseSchema)).repos,
    enabled,
  });
}

export function useIntegrations(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: automationKeys.integrations(org.id),
    queryFn: async () => (await api.get('/api/automations/integrations', automationIntegrationsResponseSchema)).integrations,
    enabled,
  });
}

export function useSaveIntegration() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ slug, enabled, settings }: { slug: string; enabled?: boolean; settings?: Record<string, unknown> }) =>
      (await api.put(`/api/automations/integrations/${slug}`, { ...(enabled !== undefined ? { enabled } : {}), ...(settings ? { settings } : {}) }, automationIntegrationResponseSchema)).integration,
    onSuccess: () => void invalidate(),
  });
}

export function useTestIntegration() {
  return useMutation({
    mutationFn: ({ slug, settings }: { slug: string; settings?: Record<string, unknown> }) =>
      api.post(`/api/automations/integrations/${slug}/test`, settings ? { settings } : {}, automationIntegrationTestSchema),
  });
}

export function useRemoveIntegration() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (slug: string) => api.delete(`/api/automations/integrations/${slug}`),
    onSuccess: () => void invalidate(),
  });
}

export function useAutomationPoll(id: string, enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: [...automationKeys.detail(org.id, id), 'poll'],
    queryFn: async () => (await api.get(`/api/automations/${id}`, automationDetailResponseSchema)).poll,
    enabled,
  });
}

export function usePollAutomationNow() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api.post(`/api/automations/${id}/poll`, {}, automationPollOutcomeSchema),
    onSuccess: () => void invalidate(),
  });
}

export function useSetPolling() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ slug, enabled, intervalSeconds }: { slug: string; enabled: boolean; intervalSeconds?: number }) =>
      (await api.put(`/api/automations/integrations/${slug}/polling`, { enabled, ...(intervalSeconds ? { intervalSeconds } : {}) }, automationIntegrationResponseSchema)).integration,
    onSuccess: () => void invalidate(),
  });
}

export function usePollIntegrationNow() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (slug: string) => api.post(`/api/automations/integrations/${slug}/poll`, {}, automationIntegrationPollSchema),
    onSuccess: () => void invalidate(),
  });
}
