import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Id } from '@hive/contracts';
import { api, useSession } from '@/shell';
import type {
  AgentApproval,
  AgentDetails,
  AgentFormValues,
  AgentOptionsResponse,
  AgentRunDetails,
  ProviderAccountStatus,
  ProviderInfo,
  ProviderLimits,
  ProviderLoginStart,
  RunDetailResponse,
} from './types';

/** Query keys — every key starts with 'agents'. */
export const agentKeys = {
  all: ['agents'] as const,
  list: (orgId: Id) => ['agents', 'list', orgId] as const,
  detail: (agentId: Id) => ['agents', 'detail', agentId] as const,
  runs: (agentId: Id) => ['agents', 'runs', agentId] as const,
  run: (runId: Id) => ['agents', 'run', runId] as const,
  options: (orgId: Id) => ['agents', 'options', orgId] as const,
  approvals: (orgId: Id) => ['agents', 'approvals', orgId] as const,
  providers: ['agents', 'providers'] as const,
  providerStatus: (provider: string) => ['agents', 'provider-status', provider] as const,
  providerLimits: (provider: string) => ['agents', 'provider-limits', provider] as const,
};

export function useAgents() {
  const { org } = useSession();
  return useQuery({
    queryKey: agentKeys.list(org.id),
    queryFn: async () => (await api.get<{ agents: AgentDetails[] }>('/api/agents')).agents,
  });
}

export function useAgent(agentId: Id | undefined) {
  return useQuery({
    queryKey: agentKeys.detail(agentId ?? ''),
    enabled: Boolean(agentId),
    queryFn: () => api.get<{ agent: AgentDetails; runs: AgentRunDetails[] }>(`/api/agents/${agentId}`),
  });
}

export function useAgentRuns(agentId: Id) {
  return useQuery({
    queryKey: agentKeys.runs(agentId),
    queryFn: async () => (await api.get<{ runs: AgentRunDetails[] }>(`/api/agents/${agentId}/runs`, { query: { limit: 50 } })).runs,
  });
}

export function useRun(runId: Id) {
  return useQuery({ queryKey: agentKeys.run(runId), queryFn: () => api.get<RunDetailResponse>(`/api/agents/runs/${runId}`), staleTime: 5_000 });
}

export function useAgentOptions() {
  const { org } = useSession();
  return useQuery({ queryKey: agentKeys.options(org.id), queryFn: () => api.get<AgentOptionsResponse>('/api/agents/options'), staleTime: 5 * 60_000 });
}

export function useApprovals() {
  const { org } = useSession();
  return useQuery({
    queryKey: agentKeys.approvals(org.id),
    queryFn: async () => (await api.get<{ approvals: AgentApproval[] }>('/api/agents/approvals')).approvals,
    refetchInterval: 60_000,
  });
}

export function useProviders() {
  return useQuery({ queryKey: agentKeys.providers, queryFn: async () => (await api.get<{ providers: ProviderInfo[] }>('/api/agents/providers')).providers });
}

export function useProviderStatus(provider: string, enabled = true) {
  return useQuery({
    queryKey: agentKeys.providerStatus(provider),
    enabled,
    queryFn: async () => (await api.get<{ status: ProviderAccountStatus }>(`/api/agents/providers/${provider}/status`)).status,
  });
}

export function useProviderLimits(provider: string, enabled: boolean) {
  return useQuery({
    queryKey: agentKeys.providerLimits(provider),
    enabled,
    staleTime: 4 * 60_000,
    refetchInterval: 5 * 60_000,
    queryFn: async () => (await api.get<{ limits: ProviderLimits }>(`/api/agents/providers/${provider}/limits`)).limits,
  });
}

export function toAgentBody(v: AgentFormValues) {
  return {
    name: v.name.trim(),
    avatar: v.avatar.trim() || null,
    role: v.role,
    description: v.description,
    persona: v.persona,
    traits: v.traits,
    instructions: v.instructions,
    model: v.model,
    provider: v.provider,
    skills: v.skills,
    apps: v.apps,
    permissions: v.permissions,
    knowledgeScope: v.knowledgeScope,
    runnerTarget: v.runnerTarget,
  };
}

export function useSaveAgent(agentId?: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (values: AgentFormValues) =>
      agentId
        ? (await api.patch<{ agent: AgentDetails }>(`/api/agents/${agentId}`, toAgentBody(values))).agent
        : (await api.post<{ agent: AgentDetails }>('/api/agents', toAgentBody(values))).agent,
    onSuccess: (agent) => {
      void qc.invalidateQueries({ queryKey: agentKeys.list(agent.orgId) });
      void qc.invalidateQueries({ queryKey: agentKeys.detail(agent.id) });
    },
  });
}

export function useDeleteAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (agent: AgentDetails) => api.delete(`/api/agents/${agent.id}`),
    onSuccess: (_r, agent) => void qc.invalidateQueries({ queryKey: agentKeys.list(agent.orgId) }),
  });
}

export function useStartRun(agentId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { prompt: string; projectId?: Id }) => (await api.post<{ run: AgentRunDetails }>(`/api/agents/${agentId}/runs`, body)).run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: agentKeys.runs(agentId) });
      void qc.invalidateQueries({ queryKey: agentKeys.detail(agentId) });
    },
  });
}

export function useCancelRun() {
  return useMutation({ mutationFn: (runId: Id) => api.post(`/api/agents/runs/${runId}/cancel`) });
}

export function useDecideApproval() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: async (input: { id: Id; decision: 'approve' | 'reject'; comment?: string }) =>
      (await api.post<{ approval: AgentApproval }>(`/api/agents/approvals/${input.id}`, { decision: input.decision, ...(input.comment ? { comment: input.comment } : {}) })).approval,
    onSuccess: (approval) => {
      void qc.invalidateQueries({ queryKey: agentKeys.approvals(org.id) });
      void qc.invalidateQueries({ queryKey: agentKeys.run(approval.runId) });
    },
  });
}

export function useMarkSeen() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (agentId: Id) => api.post(`/api/agents/${agentId}/seen`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: agentKeys.list(org.id) }),
  });
}

export function useProviderLogin(provider: string) {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: agentKeys.providerStatus(provider) });
    void qc.invalidateQueries({ queryKey: agentKeys.providerLimits(provider) });
  };
  return {
    start: useMutation({ mutationFn: async () => (await api.post<{ login: ProviderLoginStart }>(`/api/agents/providers/${provider}/login`)).login, onSettled: refresh }),
    complete: useMutation({
      mutationFn: async (input: { loginId: string; code: string }) => (await api.post<{ status: ProviderAccountStatus }>(`/api/agents/providers/${provider}/login/complete`, input)).status,
      onSettled: refresh,
    }),
    logout: useMutation({ mutationFn: () => api.post(`/api/agents/providers/${provider}/logout`), onSettled: refresh }),
  };
}

export function useUpdateProvider() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (provider: string) => (await api.post<{ provider: ProviderInfo }>(`/api/agents/providers/${provider}/update`)).provider,
    onSuccess: () => void qc.invalidateQueries({ queryKey: agentKeys.providers }),
  });
}

export async function refreshLimits(provider: string): Promise<ProviderLimits> {
  return (await api.get<{ limits: ProviderLimits }>(`/api/agents/providers/${provider}/limits`, { query: { force: 1 } })).limits;
}
