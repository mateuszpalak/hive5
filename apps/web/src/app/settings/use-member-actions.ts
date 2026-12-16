import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OrgRole } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { toast } from '@/ui';
import { useSession } from '../session';
import { settingsMessages } from '../settings.messages';
import { errorMessage } from '@hive/contracts';

export function useMemberActions(userId: string) {
  const { org } = useSession();
  const qc = useQueryClient();
  const [removing, setRemoving] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.delete(`/api/orgs/${org.id}/members/${userId}`),
    onSuccess: () => {
      setRemoving(false);
      void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) });
    },
    onError: (err) => toast.error(settingsMessages.t('member.removeFailed'), { description: errorMessage(err) }),
  });
  const change = useMutation({
    mutationFn: (role: OrgRole) => api.patch(`/api/orgs/${org.id}/members/${userId}`, { role }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) }),
    onError: (err) => toast.error(settingsMessages.t('org.roleFailed'), { description: errorMessage(err) }),
  });
  return { removing, setRemoving, remove, change };
}
