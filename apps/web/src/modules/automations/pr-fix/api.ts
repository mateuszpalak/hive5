import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { prFixesResponseSchema, prFixSwitchSchema, type Id } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';

export type PrFixOf = { taskId: Id } | { runId: Id } | { workflowRunId: Id };

const keys = {
  all: (orgId: Id) => ['automations', orgId, 'pr-fixes'] as const,
  switch: (orgId: Id, projectId: Id) => ['automations', orgId, 'pr-fix-switch', projectId] as const,
};

export function usePrFixes(of: PrFixOf) {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('automation.pr_fix.changed', () => void qc.invalidateQueries({ queryKey: keys.all(org.id) }));
  return useQuery({
    queryKey: [...keys.all(org.id), of],
    queryFn: async () => (await api.get('/api/automations/pr-fixes', prFixesResponseSchema, { query: of })).fixes,
    staleTime: 15_000,
  });
}

export function useClosePrFix() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    meta: { answersADecision: true },
    mutationFn: ({ id, reason }: { id: Id; reason: string }) => api.post(`/api/automations/pr-fixes/${id}/close`, reason ? { reason } : {}, prFixesResponseSchema),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.all(org.id) });
      void qc.invalidateQueries({ queryKey: ['dashboard', org.id] });
    },
  });
}

export const prFixSwitchQuery = (orgId: Id, projectId: Id) => ({
  queryKey: keys.switch(orgId, projectId),
  queryFn: () => api.get('/api/automations/pr-fixes/switch', prFixSwitchSchema, { query: { projectId } }),
});

export function usePrFixSwitch(projectId: Id) {
  const { org } = useSession();
  return useQuery(prFixSwitchQuery(org.id, projectId));
}

export function useSetPrFixSwitch(projectId: Id) {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { on: boolean; maxAttempts: number }) => api.put('/api/automations/pr-fixes/switch', { projectId, ...input }, prFixSwitchSchema),
    onSuccess: (data) => {
      qc.setQueryData(keys.switch(org.id, projectId), data);
      void qc.invalidateQueries({ queryKey: keys.all(org.id) });
    },
  });
}
