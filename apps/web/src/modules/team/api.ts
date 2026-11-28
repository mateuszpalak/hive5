import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DecideHandoffBody, Handoff, HandoffStatus, TeamSettings, TeamSettingsBody } from '@hive/contracts';
import { api, teamKeys, useSession } from '@/shell';

export function useHandoffs(box: 'incoming' | 'outgoing', statuses?: HandoffStatus[]) {
  const { org } = useSession();
  return useQuery({
    queryKey: [...teamKeys.handoffs(org.id, box), statuses?.join(',') ?? ''],
    queryFn: async () => (await api.get<{ handoffs: Handoff[] }>('/api/team/handoffs', { query: { box, ...(statuses ? { status: statuses.join(',') } : {}) } })).handoffs,
  });
}

export function useHandoff(id: string | null) {
  return useQuery({
    queryKey: ['team', 'handoff', id ?? ''],
    enabled: Boolean(id),
    retry: false,
    queryFn: async () => (await api.get<{ handoff: Handoff }>(`/api/team/handoffs/${id}`)).handoff,
  });
}

export function useTeamSettings() {
  const { org } = useSession();
  return useQuery({ queryKey: teamKeys.settings(org.id), queryFn: async () => (await api.get<{ settings: TeamSettings }>('/api/team/settings')).settings });
}

export function useSaveTeamSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TeamSettingsBody) => api.put<{ settings: TeamSettings }>('/api/team/settings', body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team'] }),
  });
}

export function useDecideHandoff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string } & DecideHandoffBody) => {
      const { id, ...body } = input;
      return api.post<{ handoff: Handoff }>(`/api/team/handoffs/${id}/decide`, body);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team'] }),
  });
}

export function useCancelHandoff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<{ handoff: Handoff }>(`/api/team/handoffs/${id}/cancel`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team'] }),
  });
}

export const HANDOFF_STATUS: Record<HandoffStatus, { label: string; tone: 'neutral' | 'accent' | 'success' | 'danger' | 'info' | 'warning' | 'waiting' }> = {
  pending: { label: 'Czeka na decyzję', tone: 'waiting' },
  accepted: { label: 'Przyjęte', tone: 'info' },
  running: { label: 'W toku', tone: 'accent' },
  done: { label: 'Gotowe', tone: 'success' },
  failed: { label: 'Nieudane', tone: 'danger' },
  rejected: { label: 'Odrzucone', tone: 'neutral' },
  cancelled: { label: 'Anulowane', tone: 'neutral' },
  expired: { label: 'Wygasło', tone: 'neutral' },
};
