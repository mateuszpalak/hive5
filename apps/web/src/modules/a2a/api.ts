import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateRemoteAgentBody, RemoteAgent, RemoteAgentTask } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import type { AdvertisedSkill, ExposedAgentView, ExposuresResponse, RemoteAgentsResponse, RemoteAgentTestResponse } from './types';

export const a2aKeys = {
  exposures: (orgId: string) => ['a2a', 'exposures', orgId] as const,
  remote: (orgId: string) => ['a2a', 'remote', orgId] as const,
  tasks: (remoteAgentId: string) => ['a2a', 'tasks', remoteAgentId] as const,
  card: (agentId: string) => ['a2a', 'card', agentId] as const,
};

export function useExposures() {
  const { org } = useSession();
  const qc = useQueryClient();
  const invalidate = () => void qc.invalidateQueries({ queryKey: a2aKeys.exposures(org.id) });
  // agent renames / new agents change the list
  useWsEvent('agent.created', invalidate);
  useWsEvent('agent.updated', invalidate);
  useWsEvent('agent.deleted', invalidate);
  return useQuery({ queryKey: a2aKeys.exposures(org.id), queryFn: async () => (await api.get<ExposuresResponse>('/api/a2a/exposures')).agents, staleTime: 30_000 });
}

const setExposureKey = ['a2a', 'set-exposure'] as const;

export interface SetExposureInput {
  agentId: string;
  enabled?: boolean;
  cardPublic?: boolean;
  skills?: AdvertisedSkill[] | null;
}

/**
 * Publish / unpublish an agent (and its card visibility). The switch flips immediately; on error only
 * that agent's row is rolled back, so a parallel save of another agent is not undone.
 */
export function useSetExposure() {
  const { org } = useSession();
  const qc = useQueryClient();
  const key = a2aKeys.exposures(org.id);
  const patchRow = (agentId: string, patch: Partial<ExposedAgentView>) =>
    qc.setQueryData<ExposedAgentView[]>(key, (prev) => prev?.map((a) => (a.agentId === agentId ? { ...a, ...patch } : a)));
  return useMutation({
    mutationKey: setExposureKey,
    mutationFn: (input: SetExposureInput) => {
      const { agentId, ...body } = input;
      return api.put<{ agent: ExposedAgentView }>(`/api/a2a/exposures/${agentId}`, body);
    },
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<ExposedAgentView[]>(key)?.find((a) => a.agentId === input.agentId);
      patchRow(input.agentId, {
        ...(input.enabled !== undefined ? { published: input.enabled } : {}),
        ...(input.cardPublic !== undefined ? { cardPublic: input.cardPublic } : {}),
      });
      return { before };
    },
    onError: (_err, input, context) => {
      if (context?.before) patchRow(input.agentId, { published: context.before.published, cardPublic: context.before.cardPublic });
    },
    onSuccess: ({ agent }) => {
      patchRow(agent.agentId, agent);
      void qc.invalidateQueries({ queryKey: a2aKeys.card(agent.agentId) });
    },
  });
}

/** Ids of agents whose exposure is being saved right now (per-row saving state). */
export function useSavingExposures(): Set<string> {
  const ids = useMutationState({
    filters: { mutationKey: setExposureKey, status: 'pending' },
    select: (m) => (m.state.variables as SetExposureInput | undefined)?.agentId ?? '',
  });
  return new Set(ids);
}

export function useCardPreview(agentId: string | null) {
  return useQuery({
    queryKey: a2aKeys.card(agentId ?? ''),
    queryFn: async () => (await api.get<{ card: Record<string, unknown> }>(`/api/a2a/exposures/${agentId}/card`)).card,
    enabled: Boolean(agentId),
  });
}

export function useRemoteAgents() {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('a2a.remote_agent.changed', () => void qc.invalidateQueries({ queryKey: a2aKeys.remote(org.id) }));
  return useQuery({ queryKey: a2aKeys.remote(org.id), queryFn: async () => (await api.get<RemoteAgentsResponse>('/api/a2a/remote-agents')).remoteAgents, staleTime: 30_000 });
}

function useInvalidateRemote() {
  const { org } = useSession();
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: a2aKeys.remote(org.id) });
}

export function useCreateRemoteAgent() {
  const invalidate = useInvalidateRemote();
  return useMutation({ mutationFn: (body: CreateRemoteAgentBody) => api.post<{ remoteAgent: RemoteAgent }>('/api/a2a/remote-agents', body), onSuccess: invalidate });
}

export function useUpdateRemoteAgent() {
  const invalidate = useInvalidateRemote();
  return useMutation({
    mutationFn: (input: { id: string; name?: string; enabled?: boolean; auth?: CreateRemoteAgentBody['auth'] }) => {
      const { id, ...body } = input;
      return api.patch<{ remoteAgent: RemoteAgent }>(`/api/a2a/remote-agents/${id}`, body);
    },
    onSuccess: invalidate,
  });
}

export function useDeleteRemoteAgent() {
  const invalidate = useInvalidateRemote();
  return useMutation({ mutationFn: (id: string) => api.delete(`/api/a2a/remote-agents/${id}`), onSuccess: invalidate });
}

export function useRefreshRemoteAgent() {
  const invalidate = useInvalidateRemote();
  return useMutation({ mutationFn: (id: string) => api.post<{ remoteAgent: RemoteAgent }>(`/api/a2a/remote-agents/${id}/refresh`, {}), onSuccess: invalidate });
}

export function useTestRemoteAgent() {
  const invalidate = useInvalidateRemote();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; text: string }) => api.post<RemoteAgentTestResponse>(`/api/a2a/remote-agents/${input.id}/test`, { text: input.text }),
    onSuccess: (_res, input) => {
      invalidate();
      void qc.invalidateQueries({ queryKey: a2aKeys.tasks(input.id) });
    },
  });
}

export function useRemoteTasks(remoteAgentId: string | null) {
  const qc = useQueryClient();
  useWsEvent('a2a.task.updated', ({ task }) => {
    if (task.remoteAgentId === remoteAgentId) void qc.invalidateQueries({ queryKey: a2aKeys.tasks(task.remoteAgentId) });
  });
  return useQuery({
    queryKey: a2aKeys.tasks(remoteAgentId ?? ''),
    queryFn: async () => (await api.get<{ tasks: RemoteAgentTask[] }>(`/api/a2a/remote-agents/${remoteAgentId}/tasks`)).tasks,
    enabled: Boolean(remoteAgentId),
  });
}

export function useCancelRemoteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (taskId: string) => api.post<{ task: RemoteAgentTask }>(`/api/a2a/tasks/${taskId}/cancel`, {}),
    onSuccess: ({ task }) => void qc.invalidateQueries({ queryKey: a2aKeys.tasks(task.remoteAgentId) }),
  });
}
