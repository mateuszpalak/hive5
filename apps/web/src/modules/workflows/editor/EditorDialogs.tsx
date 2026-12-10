import type { ReactNode } from 'react';
import type { Id } from '@hive/contracts';
import { Button, ConfirmDialog, Dialog } from '@/ui';
import { draftStore } from '../draft';
import { GateChangeList, type DraftView } from '../DraftPanel';
import { LongFlowDialog } from '../LongFlowSettings';
import { RunsList } from '../RunsList';
import { RunWhereDialog } from '../RunWhereSettings';
import { StartRunDialog } from '../StartRunDialog';
import { workflowsMessages } from '../messages';
import type { WorkflowDetail } from '../types';

const { t: tr } = workflowsMessages;

interface SavedDialogsProps {
  detail: WorkflowDetail;
  isDraft: boolean;
  canEdit: boolean;
  savedName: string;
  taskId: string | undefined;
  showLongFlow: boolean;
  showRunWhere: boolean;
  showRuns: boolean;
  launch: boolean;
  onCloseLongFlow: () => void;
  onCloseRunWhere: () => void;
  onCloseRuns: () => void;
  onCloseLaunch: () => void;
  guardDialog: ReactNode;
}

export function SavedWorkflowDialogs(p: SavedDialogsProps) {
  const wf = p.detail.workflow;
  return (
    <>
      {p.showLongFlow && !p.isDraft && <LongFlowDialog open onClose={p.onCloseLongFlow} workflowId={wf.id as Id} current={wf.longFlow ?? null} canEdit={p.canEdit} />}
      {p.showRunWhere && !p.isDraft && <RunWhereDialog open onClose={p.onCloseRunWhere} workflowId={wf.id as Id} authorId={wf.createdBy} current={wf.runWhere ?? null} canEdit={p.canEdit} />}
      <Dialog open={p.showRuns} onClose={p.onCloseRuns} title={tr('runs2', { name: wf.name })} size="lg">
        <RunsList filter={{ workflowId: wf.id }} showWorkflow={false} />
      </Dialog>
      {!p.isDraft && (
        <StartRunDialog
          open={p.launch}
          onClose={p.onCloseLaunch}
          workflow={{ id: wf.id as Id, name: p.savedName, projectId: wf.projectId, graph: wf.graph, longFlow: wf.longFlow ?? null }}
          initialTaskId={p.taskId}
        />
      )}
      {p.guardDialog}
    </>
  );
}

interface DraftDialogsProps {
  blocked: boolean;
  onStay: () => void;
  onLeave: () => void;
  confirmGates: boolean;
  onCloseGates: () => void;
  saving: boolean;
  onSaveAnyway: () => void;
  view: DraftView | null;
}

export function DraftDialogs(p: DraftDialogsProps) {
  return (
    <>
      <ConfirmDialog
        open={p.blocked}
        onClose={p.onStay}
        title={tr('draft.leaveTitle')}
        description={tr('draft.leaveDescription')}
        confirmLabel={tr('draft.leave')}
        danger
        onConfirm={() => {
          draftStore.set(null);
          p.onLeave();
        }}
      />
      <Dialog
        open={p.confirmGates}
        onClose={p.onCloseGates}
        title={tr('draft.saveGatesTitle')}
        description={tr('draft.saveGatesDescription')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={p.onCloseGates}>
              {tr('cancel')}
            </Button>
            <Button variant="primary" loading={p.saving} onClick={p.onSaveAnyway}>
              {tr('draft.saveAnyway')}
            </Button>
          </>
        }
      >
        <GateChangeList changes={p.view?.gateChanges ?? []} />
      </Dialog>
    </>
  );
}
