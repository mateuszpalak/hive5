import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Mention } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, Dialog, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { useMentionCandidates } from '../hooks';
import { MemberPicker } from './MemberPicker';
import { chatDialogMessages } from './messages';

const { t: tr } = chatDialogMessages;

export function NewDmDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { org } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const candidates = useMentionCandidates();
  const [members, setMembers] = useState<Mention[]>([]);
  const start = useMutation({
    mutationFn: () => chatApi.openDm(members),
    onSuccess: (channel) => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      setMembers([]);
      onClose();
      void navigate({ to: '/chat/$channelId', params: { channelId: channel.id } });
    },
    onError: (err) => toast.error(tr('dm.failed'), { description: (err as Error).message }),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('dm.title')}
      description={tr('dm.description')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" disabled={members.length === 0} loading={start.isPending} onClick={() => start.mutate()}>
            {members.length > 1 ? tr('dm.startGroup') : tr('dm.start')}
          </Button>
        </>
      }
    >
      <MemberPicker candidates={candidates} value={members} onChange={setMembers} max={8} autoFocus />
    </Dialog>
  );
}
