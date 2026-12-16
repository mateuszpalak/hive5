import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { Mention } from '@hive/contracts';
import { useSession } from '@/shell';
import { toast } from '@/ui';
import { chatApi, chatKeys } from './api';
import { chatDialogMessages } from './dialogs/messages';
import { errorMessage } from '@hive/contracts';

export function useOpenDm({ onOpened }: { onOpened?: () => void } = {}) {
  const { org } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (members: Mention[]) => chatApi.openDm(members),
    onSuccess: (channel) => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      onOpened?.();
      void navigate({ to: '/chat/$channelId', params: { channelId: channel.id } });
    },
    onError: (err) => toast.error(chatDialogMessages.t('dm.failed'), { description: errorMessage(err) }),
  });
}
