import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { projectReadinessResponseSchema, readinessTaskResponseSchema, repoReadinessResponseSchema, type Id, type ProjectReadinessResponse, type ReadinessCheck } from '@hive/contracts';
import { api, useSession } from '@/shell';

const projectKey = (orgId: Id, projectId: Id) => ['readiness', orgId, projectId] as const;

export function useProjectReadiness(projectId: Id) {
  const { org } = useSession();
  return useQuery({ queryKey: projectKey(org.id, projectId), queryFn: () => api.get(`/api/readiness/projects/${projectId}`, projectReadinessResponseSchema) });
}

export function useCheckRepo(projectId: Id) {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (repoId: Id) => (await api.post(`/api/readiness/repos/${repoId}/check`, {}, repoReadinessResponseSchema)).readiness,
    onSuccess: (readiness) => {
      const key = projectKey(org.id, projectId);
      qc.setQueryData<ProjectReadinessResponse>(key, (old) => old && { ...old, repos: old.repos.map((r) => (r.repoId === readiness.repoId ? readiness : r)) });
      return qc.invalidateQueries({ queryKey: key });
    },
  });
}

export function useFixTask(projectId: Id, repoId: Id) {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (check: ReadinessCheck) => api.post(`/api/readiness/repos/${repoId}/tasks`, { check }, readinessTaskResponseSchema),
    onSettled: () => qc.invalidateQueries({ queryKey: projectKey(org.id, projectId) }),
  });
}
