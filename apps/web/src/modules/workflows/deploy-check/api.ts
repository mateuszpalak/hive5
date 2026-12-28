import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { deployCheckSettingsViewSchema, deployChecksResponseSchema, deployFixTaskResponseSchema, type DeployCheckSettings, type Id } from '@hive/contracts';
import { api, useWsEvent } from '@/shell';

const checksKey = ['workflows', 'deploy-checks'] as const;
const settingsKey = (projectId: Id) => ['workflows', 'deploy-check-settings', projectId] as const;
const STALE_MS = 30_000;

export type DeployCheckSource = { runId: Id } | { taskId: Id };

const pathOf = (source: DeployCheckSource) => ('runId' in source ? `/api/workflows/runs/${source.runId}/deploy-checks` : `/api/workflows/tasks/${source.taskId}/deploy-checks`);

export function useDeployChecks(source: DeployCheckSource) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: checksKey });
  useWsEvent('workflow.deploy_check.changed', refresh);
  useWsEvent('workflow.pull_request.changed', refresh);
  return useQuery({ queryKey: [...checksKey, source], queryFn: () => api.get(pathOf(source), deployChecksResponseSchema).then((r) => r.checks), staleTime: STALE_MS });
}

export function useCreateFixTask(checkId: Id) {
  const qc = useQueryClient();
  return useMutation({
    meta: { answersADecision: true },
    mutationFn: () => api.post(`/api/workflows/deploy-checks/${checkId}/fix-task`, {}, deployFixTaskResponseSchema),
    onSettled: () => qc.invalidateQueries({ queryKey: checksKey }),
  });
}

export function useDismissRegression(checkId: Id) {
  const qc = useQueryClient();
  return useMutation({
    meta: { answersADecision: true },
    mutationFn: () => api.post(`/api/workflows/deploy-checks/${checkId}/dismiss`, {}),
    onSettled: () => qc.invalidateQueries({ queryKey: checksKey }),
  });
}

export function useDeployCheckSettings(projectId: Id) {
  return useQuery({ queryKey: settingsKey(projectId), queryFn: () => api.get(`/api/workflows/deploy-checks/projects/${projectId}`, deployCheckSettingsViewSchema) });
}

export function useSaveDeployCheckSettings(projectId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: DeployCheckSettings) => api.put(`/api/workflows/deploy-checks/projects/${projectId}`, settings, deployCheckSettingsViewSchema),
    onSuccess: (view) => qc.setQueryData(settingsKey(projectId), view),
  });
}
