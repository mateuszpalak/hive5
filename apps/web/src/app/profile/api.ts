import { orgMemberResponseSchema, orgMembersResponseSchema, userResponseSchema, errorMessage } from '@hive/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { Id, Me, OrgMembersResponse, UpdateProfileBody } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import type { DmMember } from '@/module-api';
import { toast } from '@/ui';
import { startDm } from '../module-provided';
import { useSession } from '../session';
import { profileMessages } from './messages';

export function useMemberProfile(userId: Id | null | undefined) {
  const { org } = useSession();
  const qc = useQueryClient();
  return useQuery({
    queryKey: [...coreKeys.member(org.id, userId ?? '')],
    enabled: Boolean(userId),
    retry: false,
    queryFn: async () => (await api.get(`/api/orgs/${org.id}/members/${userId}`, orgMemberResponseSchema)).member,
    placeholderData: () => qc.getQueryData<OrgMembersResponse>(coreKeys.members(org.id))?.members.find((m) => m.userId === userId),
  });
}

export function useOrgMembers() {
  const { org } = useSession();
  return useQuery({ queryKey: coreKeys.members(org.id), queryFn: () => api.get(`/api/orgs/${org.id}/members`, orgMembersResponseSchema) });
}

export function useUpdateProfile() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (patch: UpdateProfileBody) => api.patch('/api/me/profile', patch, userResponseSchema),
    onSuccess: ({ user }) => {
      qc.setQueryData<Me | null>(coreKeys.me, (prev) => (prev ? { ...prev, user } : prev));
      void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) });
      void qc.invalidateQueries({ queryKey: coreKeys.member(org.id, user.id) });
    },
  });
}

export function useStartDm() {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (target: DmMember) => startDm([target]),
    onSuccess: (channel) => void navigate({ to: '/chat/$channelId', params: { channelId: channel.id } }),
    onError: (err) => toast.error(profileMessages.t('openDmFailed'), { description: errorMessage(err) }),
  });
}
