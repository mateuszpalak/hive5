import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Copy, MoreHorizontal, Pencil, Trash2, Workflow } from 'lucide-react';
import type { WorkflowNodeKind } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Menu, toast } from '@/ui';
import { useDeleteWorkflow, useDuplicateWorkflow } from './api';
import { NODE_KIND_META, relativeTime } from './meta';
import type { WorkflowListItem } from './types';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

export function kindCounts(workflow: Pick<WorkflowListItem, 'graph'>): [WorkflowNodeKind, number][] {
  const counts = new Map<WorkflowNodeKind, number>();
  for (const n of workflow.graph.nodes) if (n.kind !== 'start' && n.kind !== 'end') counts.set(n.kind, (counts.get(n.kind) ?? 0) + 1);
  return [...counts.entries()];
}

function KindChips({ workflow }: { workflow: WorkflowListItem }) {
  const counts = kindCounts(workflow);
  if (!counts.length) return null;
  return (
    <span className="hidden shrink-0 gap-1 xl:flex">
      {counts.slice(0, 3).map(([kind, count]) => (
        <Badge key={kind} tone="tag">
          {NODE_KIND_META[kind].label} <span className="font-mono">{count}</span>
        </Badge>
      ))}
    </span>
  );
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
          <Button {...p} variant="ghost" size="icon-sm" aria-label={tr('moreActions')}>
            <MoreHorizontal className="size-4" />
          </Button>
        )}
        items={[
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

export function WorkflowRow({ workflow, onRun }: { workflow: WorkflowListItem; onRun: () => void }) {
  const runs = workflow.stats.total ? tr('runsLast', { runs: tr('runsCount', { count: workflow.stats.total }), last: relativeTime(workflow.stats.lastRunAt) }) : tr('notRunYet');
  return (
    <li data-list-row className="group/row relative flex min-h-[60px] items-center gap-3.5 rounded-sm border-b border-line px-2 py-2 transition-colors hover:bg-selected motion-reduce:transition-none">
      <span aria-hidden className="grid size-[30px] shrink-0 place-items-center rounded-md bg-raised text-muted max-sm:hidden">
        <Workflow className="size-[15px]" />
      </span>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="flex min-w-0 items-center gap-2">
          <Link
            to="/workflows/$workflowId"
            params={{ workflowId: workflow.id }}
            className='min-w-0 truncate text-sm font-medium text-ink outline-none after:absolute after:inset-0 after:rounded-[inherit] after:content-[""] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset'
          >
            {workflow.name}
          </Link>
          <span className="shrink-0 font-mono text-xs text-subtle">v{workflow.version}</span>
          {workflow.stats.active > 0 && (
            <Badge tone="working" className="relative z-1">
              {tr('activeCount', { count: workflow.stats.active })}
            </Badge>
          )}
          {workflow.source === 'marketplace' && (
            <Badge tone="tag" className="relative z-1 max-sm:hidden">
              Marketplace
            </Badge>
          )}
        </span>
        <span className="mt-1 block truncate text-small text-muted">
          {runs}
          {workflow.description && <> · {workflow.description}</>}
        </span>
      </span>
      <KindChips workflow={workflow} />
      <span className="relative z-1 flex shrink-0 items-center gap-1">
        <Button size="sm" variant="secondary" onClick={onRun}>
          {tr('run2')}
        </Button>
        <RowMenu workflow={workflow} />
      </span>
    </li>
  );
}
