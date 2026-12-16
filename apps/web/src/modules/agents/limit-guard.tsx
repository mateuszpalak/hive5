import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  agentChainSettingsResponseSchema,
  chainBrakeResponseSchema,
  chainBrakesResponseSchema,
  limitPauseResponseSchema,
  limitPausesResponseSchema,
  runLimitPauseResponseSchema,
  type AgentChainLimits,
  type Id,
  type LimitPauseAction,
  errorMessage,
} from '@hive/contracts';
import { api, useServerCapability, useSession, useWsEvent } from '@/shell';
import { toast } from '@/ui';
import { guardMessages } from './guard.messages';
import { flowBudgetKeys } from './flow-budget';

const { t } = guardMessages;

export const limitKeys = {
  channelPauses: (channelId: Id) => ['agents', 'limit-pauses', channelId] as const,
  channelPausesAll: ['agents', 'limit-pauses'] as const,
  runPause: (runId: Id) => ['agents', 'run-limit-pause', runId] as const,
  runPauseAll: ['agents', 'run-limit-pause'] as const,
  channelBrakes: (channelId: Id) => ['agents', 'chain-brakes', channelId] as const,
  channelBrakesAll: ['agents', 'chain-brakes'] as const,
  chainSettings: (orgId: Id) => ['agents', 'chain-settings', orgId] as const,
};

export function useChannelLimitPauses(channelId: Id) {
  const supported = useServerCapability('limit-pause') !== false;
  return useQuery({
    queryKey: limitKeys.channelPauses(channelId),
    enabled: supported,
    queryFn: async () => (await api.get(`/api/agents/limit-pauses/channel/${channelId}`, limitPausesResponseSchema)).pauses,
    staleTime: 30_000,
  });
}

export function useRunLimitPause(runId: Id, enabled = true) {
  const supported = useServerCapability('limit-pause') !== false;
  return useQuery({
    queryKey: limitKeys.runPause(runId),
    enabled: enabled && supported,
    queryFn: async () => (await api.get(`/api/agents/runs/${runId}/limit-pause`, runLimitPauseResponseSchema)).pause,
    staleTime: 30_000,
  });
}

export function useChannelChainBrakes(channelId: Id) {
  const supported = useServerCapability('chain-brake') !== false;
  return useQuery({
    queryKey: limitKeys.channelBrakes(channelId),
    enabled: supported,
    queryFn: async () => (await api.get(`/api/agents/chain-brakes/channel/${channelId}`, chainBrakesResponseSchema)).brakes,
    staleTime: 30_000,
  });
}

export function useLimitPause(id: Id) {
  return useQuery({ queryKey: [...limitKeys.channelPausesAll, 'one', id], queryFn: async () => (await api.get(`/api/agents/limit-pauses/${id}`, limitPauseResponseSchema)).pause });
}

export function useChainBrake(id: Id) {
  return useQuery({ queryKey: [...limitKeys.channelBrakesAll, 'one', id], queryFn: async () => (await api.get(`/api/agents/chain-brakes/${id}`, chainBrakeResponseSchema)).brake });
}

function useInvalidateLimitCards() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: limitKeys.channelPausesAll });
    void qc.invalidateQueries({ queryKey: limitKeys.runPauseAll });
    void qc.invalidateQueries({ queryKey: limitKeys.channelBrakesAll });
    void qc.invalidateQueries({ queryKey: flowBudgetKeys.all });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

export function LimitGuardRealtime() {
  const invalidate = useInvalidateLimitCards();
  useWsEvent('agent.limit_pause.changed', invalidate);
  useWsEvent('agent.chain_brake.changed', invalidate);
  useWsEvent('agent.flow_budget.changed', invalidate);
  return null;
}

export function useDecidePause() {
  const invalidate = useInvalidateLimitCards();
  return useMutation({
    mutationFn: (input: { id: Id; action: LimitPauseAction; handoffId?: Id }) =>
      api.post(`/api/agents/limit-pauses/${input.id}/decide`, { action: input.action, ...(input.handoffId ? { handoffId: input.handoffId } : {}) }, limitPauseResponseSchema),
    onSuccess: invalidate,
  });
}

export function useDecideBrake() {
  const invalidate = useInvalidateLimitCards();
  return useMutation({
    mutationFn: (input: { id: Id; action: 'continue' | 'stop' }) => api.post(`/api/agents/chain-brakes/${input.id}/decide`, { action: input.action }, chainBrakeResponseSchema),
    onSuccess: invalidate,
  });
}

export function useChainSettings(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: limitKeys.chainSettings(org.id),
    enabled,
    queryFn: async () => (await api.get('/api/agents/chain-settings', agentChainSettingsResponseSchema)).settings,
  });
}

export function useSaveChainSettings() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { org?: AgentChainLimits; channels?: { channelId: Id; limits: AgentChainLimits | null }[] }) => api.put('/api/agents/chain-settings', body, agentChainSettingsResponseSchema),
    onSuccess: ({ settings }) => {
      qc.setQueryData(limitKeys.chainSettings(org.id), settings);
      toast.success(t('settings.saved'));
    },
    onError: (err) => toast.error(t('saveFailed'), { description: errorMessage(err) }),
  });
}
