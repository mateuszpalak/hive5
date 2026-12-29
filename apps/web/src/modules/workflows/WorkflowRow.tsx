import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Copy, MoreHorizontal, Pencil, Trash2, Workflow } from 'lucide-react';
import type { WorkflowNodeKind } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, ListRow, Menu, toast } from '@/ui';
import { useDeleteWorkflow, useDuplicateWorkflow } from './api';
import { formatDateTime, NODE_KIND_META, relativeTime } from './meta';
import type { WorkflowListItem } from './types';
import { workflowsListMessages } from './list.messages';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;
const { t: tl } = workflowsListMessages;

export function kindCounts(workflow: Pick<WorkflowListItem, 'graph'>): [WorkflowNodeKind, number][] {
  const counts = new Map<WorkflowNodeKind, number>();
  for (const n of workflow.graph.nodes) if (n.kind !== 'start' && n.kind !== 'end') counts.set(n.kind, (counts.get(n.kind) ?? 0) + 1);
  return [...counts.entries()];
}

export function workflowFacts(workflow: Pick<WorkflowListItem, 'graph' | 'version' | 'source' | 'stats'>): string[] {
  return [
    [`v${workflow.version}`, ...(workflow.source === 'marketplace' ? ['Marketplace'] : []), ...(workflow.stats.total ? [tr('runsCount', { count: workflow.stats.total })] : [])].join(' · '),
    ...kindCounts(workflow).map(([kind, count]) => `${NODE_KIND_META[kind].label}: ${count}`),
  ];
}

function RowMenu({ workflow }: { workflow: WorkflowListItem }) {
  const navigate = useNavigate();
  const { user, hasRole } = useSession();
  const duplicate = useDuplicateWorkflow();
  const remove = useDeleteWorkflow();
  const [confirm, setConfirm] = useState(false);
  const canDelete = workflow.createdBy === user.id || hasRole('admin');
  return (
    <>
      <Menu
        align="end"
        trigger={(p) => (
          <Button {...p} variant="ghost" size="icon" aria-label={tr('moreActions')}>
            <MoreHorizontal className="size-4" />
          </Button>
        )}
        items={[
          ...workflowFacts(workflow).map((label) => ({ type: 'label' as const, label })),
          { type: 'separator' },
          { label: tr('edit'), icon: <Pencil />, onSelect: () => void navigate({ to: '/workflows/$workflowId', params: { workflowId: workflow.id } }) },
          {
            label: tr('duplicate'),
            icon: <Copy />,
            onSelect: () =>
              void duplicate.mutateAsync(workflow.id).then(
                (wf) => toast.success(tr('copyCreated'), { description: wf.name }),
                (err: Error) => toast.error(tr('couldNotDuplicate'), { description: err.message }),
              ),
          },
          ...(canDelete ? [{ label: tr('delete'), icon: <Trash2 />, danger: true, onSelect: () => setConfirm(true) }] : []),
        ]}
      />
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={tr('deleteTheWorkflow')}
        description={tr('willBeArchivedTheRun', { name: workflow.name })}
        confirmLabel={tr('delete')}
        danger
        loading={remove.isPending}
        onConfirm={() =>
          void remove.mutateAsync(workflow.id).then(
            () => {
              setConfirm(false);
              toast.success(tr('workflowDeleted'));
            },
            (err: Error) => toast.error(tr('couldNotDelete'), { description: err.message }),
          )
        }
      />
    </>
  );
}

function WorkflowState({ workflow, waiting }: { workflow: WorkflowListItem; waiting: number }) {
  const lastRun = workflow.stats.lastRunAt;
  if (waiting > 0) return <Badge tone="waiting">{tr('waitingForADecision')}</Badge>;
  if (workflow.stats.active > 0) return <Badge tone="working">{tr('activeCount', { count: workflow.stats.active })}</Badge>;
  return <span title={lastRun ? formatDateTime(lastRun) : undefined}>{lastRun ? tl('lastRunWhen', { when: relativeTime(lastRun) }) : tr('notRunYet')}</span>;
}

export function WorkflowRow({ workflow, waiting = 0, onRun }: { workflow: WorkflowListItem; waiting?: number; onRun: () => void }) {
  return (
    <ListRow
      to="/workflows/$workflowId"
      params={{ workflowId: workflow.id }}
      leading={<Workflow aria-hidden />}
      title={workflow.name}
      description={workflow.description && <span title={workflow.description}>{workflow.description}</span>}
      meta={<WorkflowState workflow={workflow} waiting={waiting} />}
      metaBelowOnPhone
      actionsVisible
      actions={
        <>
          <Button variant="secondary" onClick={onRun}>
            {tr('run2')}
          </Button>
          <RowMenu workflow={workflow} />
        </>
      }
    />
  );
}
