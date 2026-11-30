import { agentsResponseSchema } from '@hive/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { AgentDetails, Id, Me, OrgMemberResponse, OrgMembersResponse, UpdateProfileBody, User } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { toast } from '@/ui';
import { useSession } from '../session';
import { profileMessages } from './messages';

/** one org member with profile and org role */
export function useMemberProfile(userId: Id | null | undefined) {
  const { org } = useSession();
  const qc = useQueryClient();
  return useQuery({
    queryKey: [...coreKeys.member(org.id, userId ?? '')],
    enabled: Boolean(userId),
    retry: false,
    queryFn: async () => (await api.get<OrgMemberResponse>(`/api/orgs/${org.id}/members/${userId}`)).member,
    // the member list (settings, owner names) is usually loaded already: show it while the profile loads
    placeholderData: () => qc.getQueryData<OrgMembersResponse>(coreKeys.members(org.id))?.members.find((m) => m.userId === userId),
  });
}

export function useOrgMembers() {
  const { org } = useSession();
  return useQuery({ queryKey: coreKeys.members(org.id), queryFn: () => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`) });
}

/** same cache entry as the agents module (`agentKeys.detail`) */
export function useAgentProfile(agentId: Id | null | undefined) {
  return useQuery({
    queryKey: ['agents', 'detail', agentId ?? ''],
    enabled: Boolean(agentId),
    retry: false,
    queryFn: () => api.get<{ agent: AgentDetails }>(`/api/agents/${agentId}`),
  });
}

/** agents in the org (same cache entry as the agents module list) */
export function useOrgAgents(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: ['agents', 'list', org.id],
    enabled,
    queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents,
  });
}

export function useUpdateProfile() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (patch: UpdateProfileBody) => api.patch<{ user: User }>('/api/me/profile', patch),
    onSuccess: ({ user }) => {
      qc.setQueryData<Me | null>(coreKeys.me, (prev) => (prev ? { ...prev, user } : prev));
      void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) });
      void qc.invalidateQueries({ queryKey: coreKeys.member(org.id, user.id) });
    },
  });
}

/** "Write a message": open (or create) the DM with a person or an agent and go there */
export function useStartDm() {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (target: { kind: 'user' | 'agent'; id: Id }) => api.post<{ channel: { id: Id } }>('/api/chat/dms', { members: [target] }),
    onSuccess: ({ channel }) => void navigate({ to: '/chat/$channelId', params: { channelId: channel.id } }),
    onError: (err) => toast.error(profileMessages.t('openDmFailed'), { description: (err as Error).message }),
  });
}
