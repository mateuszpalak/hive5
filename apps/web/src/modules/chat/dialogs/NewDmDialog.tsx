import { useState } from 'react';
import type { Mention } from '@hive/contracts';
import { Button, Dialog } from '@/ui';
import { useOpenDm } from '../dm';
import { useMentionCandidates } from '../hooks';
import { MemberPicker } from './MemberPicker';
import { chatDialogMessages } from './messages';

const { t: tr } = chatDialogMessages;

export function NewDmDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const candidates = useMentionCandidates();
  const [members, setMembers] = useState<Mention[]>([]);
  const start = useOpenDm({
    onOpened: () => {
      setMembers([]);
      onClose();
    },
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
          <Button variant="primary" disabled={members.length === 0} loading={start.isPending} onClick={() => start.mutate(members)}>
            {members.length > 1 ? tr('dm.startGroup') : tr('dm.start')}
          </Button>
        </>
      }
    >
      <MemberPicker candidates={candidates} value={members} onChange={setMembers} max={8} autoFocus />
    </Dialog>
  );
}
