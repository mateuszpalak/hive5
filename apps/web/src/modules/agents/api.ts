import {
  agentApprovalsResponseSchema,
  agentDetailResponseSchema,
  agentResponseSchema,
  agentRunDetailResponseSchema,
  agentRunResponseSchema,
  agentRunsResponseSchema,
  agentsResponseSchema,
} from '@hive/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AutonomyLevel, Device, Id, LongFlowSettings } from '@hive/contracts';
import { api, useSession } from '@/shell';
import type {
  AgentActivityRow,
  AgentApproval,
  AgentDetails,
  AgentFormValues,
  AgentOptionsResponse,
  AgentRunWorkSummary,
  AgentUsageResponse,
  RunUsageResponse,
  ProviderAccountStatus,
  ProviderInfo,
  ProviderLimits,
  ProviderLoginStart,
} from './types';

/** Query keys: every key starts with 'agents'. */
export const agentKeys = {
  all: ['agents'] as const,
  list: (orgId: Id) => ['agents', 'list', orgId] as const,
  detail: (agentId: Id) => ['agents', 'detail', agentId] as const,
  runs: (agentId: Id) => ['agents', 'runs', agentId] as const,
  run: (runId: Id) => ['agents', 'run', runId] as const,
  options: (orgId: Id) => ['agents', 'options', orgId] as const,
  approvals: (orgId: Id) => ['agents', 'approvals', orgId] as const,
  /** approvals of agent turns in one chat channel (cards in the conversation) */
  chatApprovals: (channelId: Id) => ['agents', 'chat-approvals', channelId] as const,
  chatApprovalsAll: ['agents', 'chat-approvals'] as const,
  providers: ['agents', 'providers'] as const,
  providerStatus: (provider: string) => ['agents', 'provider-status', provider] as const,
  providerLimits: (provider: string) => ['agents', 'provider-limits', provider] as const,
  serverLogins: ['agents', 'server-logins'] as const,
  usage: (agentId: Id, days: number) => ['agents', 'usage', agentId, days] as const,
  runUsage: (runId: Id) => ['agents', 'run-usage', runId] as const,
  activity: (runId: Id) => ['agents', 'activity', runId] as const,
  workSummary: (runId: Id) => ['agents', 'work-summary', runId] as const,
  /** D80: the runs I pay for that are still active (the Agents sidebar) */
  activeRuns: (orgId: Id) => ['agents', 'active-runs', orgId] as const,
};

export function useAgents() {
  const { org } = useSession();
  return useQuery({
    queryKey: agentKeys.list(org.id),
    queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents,
  });
}

export function useAgent(agentId: Id | undefined) {
  return useQuery({
    queryKey: agentKeys.detail(agentId ?? ''),
    enabled: Boolean(agentId),
    queryFn: () => api.get(`/api/agents/${agentId}`, agentDetailResponseSchema),
  });
}

/** PLQ-609: `projectId` = a project's id, `none` (runs without a project) or undefined (all projects) */
export function useAgentRuns(agentId: Id, projectId?: string) {
  return useQuery({
    queryKey: [...agentKeys.runs(agentId), projectId ?? 'all'],
    queryFn: async () => (await api.get(`/api/agents/${agentId}/runs`, agentRunsResponseSchema, { query: { limit: 50, projectId } })).runs,
  });
}

export function useRun(runId: Id) {
  return useQuery({ queryKey: agentKeys.run(runId), queryFn: () => api.get(`/api/agents/runs/${runId}`, agentRunDetailResponseSchema), staleTime: 5_000 });
}

export function useAgentOptions() {
  const { org } = useSession();
  return useQuery({ queryKey: agentKeys.options(org.id), queryFn: () => api.get<AgentOptionsResponse>('/api/agents/options'), staleTime: 5 * 60_000 });
}

export function useApprovals() {
  const { org } = useSession();
  return useQuery({
    queryKey: agentKeys.approvals(org.id),
    queryFn: async () => (await api.get('/api/agents/approvals', agentApprovalsResponseSchema)).approvals,
    refetchInterval: 60_000,
  });
}

/** Org scoped: `installed` follows the org's marketplace installations. */
export function useProviders() {
  const { org } = useSession();
  return useQuery({ queryKey: [...agentKeys.providers, org.id], queryFn: async () => (await api.get<{ providers: ProviderInfo[] }>('/api/agents/providers')).providers });
}

export const providerStatusQuery = (provider: string) => ({
  queryKey: agentKeys.providerStatus(provider),
  queryFn: async () => (await api.get<{ status: ProviderAccountStatus }>(`/api/agents/providers/${provider}/status`)).status,
});

export function useProviderStatus(provider: string, enabled = true) {
  return useQuery({ ...providerStatusQuery(provider), enabled });
}

/** PLQ-620 (D85): with `deviceId`, the limits of the account that device is signed in to */
export function useProviderLimits(provider: string, enabled: boolean, deviceId?: Id) {
  return useQuery({
    queryKey: deviceId ? [...agentKeys.providerLimits(provider), deviceId] : agentKeys.providerLimits(provider),
    enabled,
    staleTime: 4 * 60_000,
    refetchInterval: 5 * 60_000,
    queryFn: async () => (await api.get<{ limits: ProviderLimits }>(`/api/agents/providers/${provider}/limits`, deviceId ? { query: { deviceId } } : undefined)).limits,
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
    invocationPolicy: { mode: v.invocationPolicy.mode, allowlist: v.invocationPolicy.mode === 'allowlist' ? v.invocationPolicy.allowlist : [] },
    guards: v.guards,
    planFirst: v.planFirst,
    reviewModels: v.reviewModels?.length ? v.reviewModels : null,
    // PLQ-562: extra domains only with `allowlist_plus`
    network: { mode: v.network.mode, extraDomains: v.network.mode === 'allowlist_plus' ? v.network.extraDomains : [] },
  };
}

/** PLAN §15.1 p.8: usage of an agent per day and per run (owner and admins; 403 otherwise) */
export function useAgentUsage(agentId: Id, days: number, enabled: boolean) {
  return useQuery({
    queryKey: agentKeys.usage(agentId, days),
    enabled,
    staleTime: 30_000,
    queryFn: () => api.get<AgentUsageResponse>(`/api/agents/${agentId}/usage`, { query: { days } }),
  });
}

/** per-turn usage of a run; null when the viewer may not see it */
export function useRunUsage(runId: Id) {
  return useQuery({
    queryKey: agentKeys.runUsage(runId),
    staleTime: 10_000,
    queryFn: async () => api.get<RunUsageResponse>(`/api/agents/runs/${runId}/usage`).catch(() => null),
  });
}

/** PLAN §15.1 p.13: readable activity rows of a run */
export function useRunActivity(runId: Id, enabled = true) {
  return useQuery({
    queryKey: agentKeys.activity(runId),
    enabled,
    queryFn: async () => (await api.get<{ rows: AgentActivityRow[] }>(`/api/agents/runs/${runId}/activity`)).rows,
  });
}

const SUMMARY_BATCH = 50;
let queued = new Map<Id, ((s: AgentRunWorkSummary | null) => void)[]>();
let batchTimer: ReturnType<typeof setTimeout> | null = null;

async function flushSummaries(): Promise<void> {
  const batch = queued;
  queued = new Map();
  batchTimer = null;
  const ids = [...batch.keys()];
  for (let i = 0; i < ids.length; i += SUMMARY_BATCH) {
    const chunk = ids.slice(i, i + SUMMARY_BATCH);
    // a run the viewer may not read (another person's DM) is simply missing from the answer
    const found = await api
      .get<{ summaries: AgentRunWorkSummary[] }>('/api/agents/runs/summaries', { query: { ids: chunk.join(',') } })
      .then((r) => new Map(r.summaries.map((s) => [s.runId, s])))
      .catch(() => new Map<Id, AgentRunWorkSummary>());
    for (const id of chunk) for (const resolve of batch.get(id) ?? []) resolve(found.get(id) ?? null);
  }
}

/** Summaries of the replies on screen are fetched together (one request per ~50 runs). */
export function loadWorkSummary(runId: Id): Promise<AgentRunWorkSummary | null> {
  return new Promise((resolve) => {
    const waiting = queued.get(runId);
    if (waiting) waiting.push(resolve);
    else queued.set(runId, [resolve]);
    batchTimer ??= setTimeout(() => void flushSummaries(), 16);
  });
}

export function useWorkSummary(runId: Id | null) {
  return useQuery({
    queryKey: agentKeys.workSummary(runId ?? ''),
    enabled: Boolean(runId),
    staleTime: 60_000,
    queryFn: () => loadWorkSummary(runId!),
  });
}

/** `!off` / `!on` from the agent page */
export function useSetAgentDisabled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { agentId: Id; disabled: boolean }) => (await api.patch<{ agent: AgentDetails }>(`/api/agents/${input.agentId}`, { disabled: input.disabled })).agent,
    onSuccess: (agent) => {
      void qc.invalidateQueries({ queryKey: agentKeys.list(agent.orgId) });
      void qc.invalidateQueries({ queryKey: agentKeys.detail(agent.id) });
    },
  });
}

export function useSaveAgent(agentId?: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (values: AgentFormValues) =>
      agentId ? (await api.patch(`/api/agents/${agentId}`, toAgentBody(values), agentResponseSchema)).agent : (await api.post('/api/agents', toAgentBody(values), agentResponseSchema)).agent,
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
    mutationFn: async (body: {
      prompt: string;
      projectId?: Id;
      repoId?: Id;
      runnerTarget?: string;
      autonomyLevel?: AutonomyLevel;
      planFirst?: boolean;
      longFlow?: LongFlowSettings;
      waitForMe?: boolean;
    }) => (await api.post(`/api/agents/${agentId}/runs`, body, agentRunResponseSchema)).run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: agentKeys.runs(agentId) });
      void qc.invalidateQueries({ queryKey: agentKeys.detail(agentId) });
    },
  });
}

export function useCancelRun() {
  return useMutation({ mutationFn: (runId: Id) => api.post(`/api/agents/runs/${runId}/cancel`) });
}

/** waiting_for_runner → try the device again / run it on the server instead (PLAN §4a) */
export function useRunnerAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { runId: Id; action: 'resume' | 'move-to-server' }) => api.post(`/api/agents/runs/${input.runId}/${input.action}`),
    onSuccess: (_r, input) => void qc.invalidateQueries({ queryKey: agentKeys.run(input.runId) }),
  });
}

/** Devices the user can pick as a runner (own + shared). Empty when the runners module is off. */
/** D80: my active runs (queued, running, waiting for me or for a device) with their worktree. */
export function useActiveRuns() {
  const { org } = useSession();
  return useQuery({
    queryKey: agentKeys.activeRuns(org.id),
    queryFn: async () => (await api.get('/api/agents/runs/active', agentRunsResponseSchema)).runs,
    staleTime: 10_000,
    // the branch arrives after the start (the device's snapshot); events cover the rest
    refetchInterval: 30_000,
  });
}

export function useRunnerDevices() {
  return useQuery({
    queryKey: ['runners', 'devices', 'picker'],
    queryFn: async () => (await api.get<{ devices: Device[] }>('/api/runners/devices').catch(() => ({ devices: [] as Device[] }))).devices,
    staleTime: 30_000,
  });
}

/** What happened to the lesson from a rejection reason (server lessons.ts; null: no reason / not saved). */
export type LessonScope = 'shared' | 'suggested';

export function useDecideApproval() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: async (input: { id: Id; decision: 'approve' | 'reject'; comment?: string; lesson?: boolean }) =>
      api.post<{ approval: AgentApproval; lesson: LessonScope | null }>(`/api/agents/approvals/${input.id}`, {
        decision: input.decision,
        ...(input.comment ? { comment: input.comment } : {}),
        ...(input.lesson === false ? { lesson: false } : {}),
      }),
    onSuccess: ({ approval }) => {
      void qc.invalidateQueries({ queryKey: agentKeys.approvals(org.id) });
      void qc.invalidateQueries({ queryKey: agentKeys.run(approval.runId) });
      void qc.invalidateQueries({ queryKey: agentKeys.chatApprovalsAll });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

/** Approvals (pending and decided) of the agent turns in a chat channel. */
export function useChannelApprovals(channelId: Id) {
  return useQuery({
    queryKey: agentKeys.chatApprovals(channelId),
    queryFn: async () => (await api.get(`/api/agents/approvals/channel/${channelId}`, agentApprovalsResponseSchema)).approvals,
    staleTime: 30_000,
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
    /** PLQ-576 (D60): delete the deprecated login stored on the server */
    removeServerLogin: useMutation({
      mutationFn: async () => await api.delete<{ removed: boolean; status: ProviderAccountStatus }>(`/api/agents/providers/${provider}/server-login`),
      onSettled: refresh,
    }),
  };
}

/** PLQ-576 (D60): org members who still have a login stored on the server, per provider (admins) */
export interface ServerLoginsCount {
  provider: string;
  members: number;
}

export function useServerLogins(enabled: boolean) {
  const { org } = useSession();
  return useQuery({
    queryKey: [...agentKeys.serverLogins, org.id],
    enabled,
    queryFn: async () => (await api.get<{ serverLogins: ServerLoginsCount[] }>('/api/agents/providers/server-logins')).serverLogins,
  });
}

export function useRemoveServerLogins() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => await api.delete<{ removed: number; serverLogins: ServerLoginsCount[] }>('/api/agents/providers/server-logins'),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: agentKeys.serverLogins });
      void qc.invalidateQueries({ queryKey: ['agents', 'provider-status'] });
    },
  });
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
