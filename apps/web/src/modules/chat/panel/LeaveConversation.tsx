import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSession } from '@/shell';
import { ConfirmDialog, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import type { ChannelSummary } from '../types';
import { chatPanelMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = chatPanelMessages;

export function LeaveConversationDialog({ channel, open, onClose }: { channel: ChannelSummary; open: boolean; onClose: () => void }) {
  const { org } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const leave = useMutation({
    mutationFn: () => chatApi.leave(channel.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      onClose();
      toast.success(tr('dm.left'));
      void navigate({ to: '/chat' });
    },
    onError: (err) => toast.error(tr('leaveFailed'), { description: errorMessage(err) }),
  });
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={() => leave.mutate()}
      loading={leave.isPending}
      danger
      title={tr('dm.leaveTitle')}
      description={tr('dm.leaveHint')}
      confirmLabel={tr('leave')}
    />
  );
}
