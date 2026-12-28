import { handoffResponseSchema, handoffsResponseSchema, teamSettingsResponseSchema } from '@hive/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DecideHandoffBody, HandoffStatus, TeamSettingsBody } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { teamKeys } from './HandoffDialog';
import { teamMessages } from './messages';

export function useHandoffs(box: 'incoming' | 'outgoing', statuses?: HandoffStatus[]) {
  const { org } = useSession();
  return useQuery({
    queryKey: [...teamKeys.handoffs(org.id, box), statuses?.join(',') ?? ''],
    queryFn: async () => (await api.get('/api/team/handoffs', handoffsResponseSchema, { query: { box, ...(statuses ? { status: statuses.join(',') } : {}) } })).handoffs,
  });
}

export function useHandoff(id: string | null) {
  return useQuery({
    queryKey: ['team', 'handoff', id ?? ''],
    enabled: Boolean(id),
    retry: false,
    queryFn: async () => (await api.get(`/api/team/handoffs/${id}`, handoffResponseSchema)).handoff,
  });
}

export function useTeamSettings() {
  const { org } = useSession();
  return useQuery({ queryKey: teamKeys.settings(org.id), queryFn: async () => (await api.get('/api/team/settings', teamSettingsResponseSchema)).settings });
}

export function useSaveTeamSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TeamSettingsBody) => api.put('/api/team/settings', body, teamSettingsResponseSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team'] }),
  });
}

export function useDecideHandoff() {
  const qc = useQueryClient();
  return useMutation({
    meta: { answersADecision: true },
    mutationFn: (input: { id: string } & DecideHandoffBody) => {
      const { id, ...body } = input;
      return api.post(`/api/team/handoffs/${id}/decide`, body, handoffResponseSchema);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team'] }),
  });
}

export function useCancelHandoff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/api/team/handoffs/${id}/cancel`, {}, handoffResponseSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team'] }),
  });
}

type HandoffTone = 'neutral' | 'accent' | 'success' | 'danger' | 'info' | 'warning' | 'waiting';

const status = (s: HandoffStatus, tone: HandoffTone) => ({
  tone,
  get label() {
    return teamMessages.t(`status.${s}`);
  },
});

export const HANDOFF_STATUS: Record<HandoffStatus, { readonly label: string; tone: HandoffTone }> = {
  pending: status('pending', 'waiting'),
  accepted: status('accepted', 'info'),
  running: status('running', 'accent'),
  done: status('done', 'success'),
  failed: status('failed', 'danger'),
  rejected: status('rejected', 'neutral'),
  cancelled: status('cancelled', 'neutral'),
  expired: status('expired', 'neutral'),
};
