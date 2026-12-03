import { useEffect, useState } from 'react';
import { Laptop } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { RunWhereField } from '@/shell';
import { Button, Dialog, toast } from '@/ui';
import { useSetWorkflowRunWhere } from './api';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

/**
 * PLQ-574 (D60, b2): the workflow's "Where to run" for automatic starts. Minimal: one select of
 * the author's devices (the polished settings come with PLQ-577).
 */
export function RunWhereDialog({
  open,
  onClose,
  workflowId,
  authorId,
  current,
  canEdit,
}: {
  open: boolean;
  onClose: () => void;
  workflowId: Id;
  authorId: Id | null;
  current: string | null | undefined;
  canEdit: boolean;
}) {
  const [value, setValue] = useState<string | null>(current ?? null);
  const save = useSetWorkflowRunWhere(workflowId);
  useEffect(() => {
    if (open) setValue(current ?? null);
  }, [open, current]);
  const submit = async () => {
    try {
      await save.mutateAsync(value);
      toast.success(tr('runWhere.saved'));
      onClose();
    } catch (err) {
      toast.error(tr('couldNotSave'), { description: (err as Error).message });
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('runWhere.title')}
      description={tr('runWhere.description')}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr('cancel')}
          </Button>
          {canEdit && (
            <Button variant="primary" icon={<Laptop className="size-4" />} loading={save.isPending} onClick={() => void submit()}>
              {tr('save')}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        {!canEdit && <p className="rounded-lg bg-surface-2 p-2.5 text-xs text-muted">{tr('runWhere.authorOrAdmin')}</p>}
        <RunWhereField value={value} onChange={setValue} authorId={authorId} disabled={!canEdit} />
      </div>
    </Dialog>
  );
}
