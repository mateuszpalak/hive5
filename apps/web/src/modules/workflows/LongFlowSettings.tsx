import { useEffect, useState } from 'react';
import { Gauge } from 'lucide-react';
import type { DecideAndReportSettings, Id, LongFlowSettingsInput, WorkflowLongFlowDefault } from '@hive/contracts';
import { checkDecideAndReport, decideAndReportDraft, DecideAndReportFields, type DecideAndReportDraft } from '@/shell';
import { Badge, Button, Dialog, toast } from '@/ui';
import { useSetWorkflowLongFlow } from './api';
import { workflowsMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = workflowsMessages;

export function longFlowDraft(settings: DecideAndReportSettings | null | undefined): DecideAndReportDraft {
  return decideAndReportDraft(settings);
}

export function longFlowSettingsOf(draft: DecideAndReportDraft): LongFlowSettingsInput | null {
  if (!draft.on) return { mode: 'ask' };
  return checkDecideAndReport(draft).settings ?? null;
}

export function LongFlowChip() {
  return (
    <Badge tone="warning" title={tr('longFlow.chipHelp')}>
      {tr('longFlow.chip')}
    </Badge>
  );
}

export function LongFlowDialog({
  open,
  onClose,
  workflowId,
  current,
  canEdit,
}: {
  open: boolean;
  onClose: () => void;
  workflowId: Id;
  current: WorkflowLongFlowDefault | null | undefined;
  canEdit: boolean;
}) {
  const [draft, setDraft] = useState<DecideAndReportDraft>(() => longFlowDraft(current?.settings));
  const save = useSetWorkflowLongFlow(workflowId);
  useEffect(() => {
    if (open) setDraft(longFlowDraft(current?.settings));
  }, [open, current]);
  const check = checkDecideAndReport(draft);
  const body = longFlowSettingsOf(draft);
  const submit = async () => {
    if (!body) return;
    try {
      await save.mutateAsync(body);
      toast.success(draft.on ? tr('longFlow.savedOn') : tr('longFlow.savedOff'));
      onClose();
    } catch (err) {
      toast.error(tr('couldNotSave'), { description: errorMessage(err) });
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('longFlow.dialogTitle')}
      description={tr('longFlow.dialogDescription')}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr('cancel')}
          </Button>
          {canEdit && (
            <Button variant="primary" icon={<Gauge className="size-4" />} loading={save.isPending} disabled={!body} onClick={() => void submit()}>
              {tr('save')}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        {!canEdit && <p className="rounded-lg bg-surface-2 p-2.5 text-xs text-muted">{tr('longFlow.authorOrAdmin')}</p>}
        <DecideAndReportFields draft={draft} onChange={setDraft} errors={check.errors} disabled={!canEdit} />
        <p className="text-xs leading-relaxed text-muted">{tr('longFlow.unattendedNote')}</p>
      </div>
    </Dialog>
  );
}
