import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Copy, MoreHorizontal, Pencil, Trash2, Workflow } from 'lucide-react';
import type { WorkflowNodeKind } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Menu, toast } from '@/ui';
import { useDeleteWorkflow, useDuplicateWorkflow } from './api';
import { formatDateTime, NODE_KIND_META, relativeTime } from './meta';
import type { WorkflowListItem } from './types';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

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

export function WorkflowRow({ workflow, waiting = 0, onRun }: { workflow: WorkflowListItem; waiting?: number; onRun: () => void }) {
  const lastRun = workflow.stats.lastRunAt;
  return (
    <li data-list-row className="group/row relative flex min-h-11 items-center gap-3 rounded-sm border-b border-line px-2 py-1.5 transition-colors hover:bg-selected motion-reduce:transition-none">
      <Workflow aria-hidden className="size-4 shrink-0 text-subtle max-sm:hidden" />
      <span className="flex min-w-0 flex-1 flex-col gap-x-3 sm:flex-row sm:items-center">
        <Link
          to="/workflows/$workflowId"
          params={{ workflowId: workflow.id }}
          className='min-w-0 truncate text-sm font-medium text-ink outline-none after:absolute after:inset-0 after:rounded-[inherit] after:content-[""] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset sm:max-w-[50%] sm:shrink-0'
        >
          {workflow.name}
        </Link>
        {workflow.description && (
          <span className="min-w-0 truncate text-small text-muted sm:flex-1" title={workflow.description}>
            {workflow.description}
          </span>
        )}
        <span className="flex shrink-0 items-center gap-3 max-sm:mt-1 sm:ml-auto">
          {waiting > 0 ? <Badge tone="waiting">{tr('waitingForADecision')}</Badge> : workflow.stats.active > 0 && <Badge tone="working">{tr('activeCount', { count: workflow.stats.active })}</Badge>}
          <span className="text-xs text-subtle" title={lastRun ? formatDateTime(lastRun) : undefined}>
            {lastRun ? relativeTime(lastRun) : tr('notRunYet')}
          </span>
        </span>
      </span>
      <span className="relative z-1 flex shrink-0 items-center gap-1">
        <Button variant="secondary" onClick={onRun}>
          {tr('run2')}
        </Button>
        <RowMenu workflow={workflow} />
      </span>
    </li>
  );
}
