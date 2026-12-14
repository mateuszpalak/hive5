import { forwardRef, type HTMLAttributes } from 'react';
import { CalendarDays, MoreHorizontal, SquareKanban, Workflow } from 'lucide-react';
import type { Task } from '@hive/contracts';
import { Button, cn, Menu, type MenuItem } from '@/ui';
import { cardLive, formatDate, isOverdue, PRIORITY_LABEL, PRIORITY_SHORT } from './format';
import { ActorAvatar, LabelChip, MetaChip, SourceBadge, actorDisplayName, useActorLookup } from './parts';
import type { TaskColumn } from './types';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

export interface TaskCardProps extends HTMLAttributes<HTMLDivElement> {
  task: Task;
  taskKey: string;
  columns: TaskColumn[];
  onOpen: () => void;
  onMove?: (status: string) => void;
  boardName?: string | undefined;
  dragging?: boolean;
  overlay?: boolean;
  selected?: boolean;
}

const LIVE_DOT = { waiting: 'bg-honey', working: 'bg-working', conversation: 'bg-subtle' } as const;

function LiveLine({ task }: { task: Task }) {
  const live = cardLive(task);
  if (!live) return null;
  const text = live.tone === 'waiting' ? t('card.waiting') : live.tone === 'working' ? t('card.working', { name: live.agentName ?? '' }) : t('fromAConversation');
  return (
    <p className={cn('flex min-w-0 items-center gap-1.5 text-small', live.tone === 'waiting' ? 'text-on-waiting' : 'text-muted')}>
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', LIVE_DOT[live.tone], live.tone === 'working' && 'motion-safe:animate-pulse')} />
      <span className="truncate">{text}</span>
    </p>
  );
}

export const TaskCard = forwardRef<HTMLDivElement, TaskCardProps>(function TaskCard({ task, taskKey, columns, onOpen, onMove, boardName, dragging, overlay, selected, className, ...rest }, ref) {
  const lookup = useActorLookup();
  const workflowRuns = task.links.filter((l) => l.kind === 'workflow_run').length;
  const column = columns.find((c) => c.key === task.status);
  const moveItems: MenuItem[] = [{ type: 'label', label: t('moveTo') }, ...columns.filter((c) => c.key !== task.status).map((c) => ({ label: c.name, onSelect: () => onMove?.(c.key) }))];
  const hasMeta = task.labels.length > 0 || !!task.dueAt || task.source.kind !== 'hive' || !!boardName || workflowRuns > 0;

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      aria-label={`${taskKey}: ${task.title}`}
      aria-current={selected || undefined}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) onOpen();
      }}
      className={cn(
        'group relative flex cursor-grab touch-manipulation flex-col gap-1.5 rounded-md border bg-panel px-2.5 pt-2.5 pb-2 text-left transition-colors duration-(--motion-normal) ease-sharp select-none hover:border-line-strong hover:bg-[linear-gradient(var(--color-selected),var(--color-selected))] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing motion-reduce:transition-none',
        selected ? 'border-line-strong bg-[linear-gradient(var(--color-selected),var(--color-selected))]' : 'border-line',
        dragging && 'opacity-40',
        overlay && 'cursor-grabbing border-line-strong shadow-float',
        column?.isDone && !overlay && 'opacity-80',
        className,
      )}
      {...rest}
    >
      <div className="flex h-4 items-center gap-1.5 font-mono text-xs text-subtle">
        <span className="shrink-0 whitespace-nowrap">{taskKey}</span>
        <span className="flex-1" />
        {PRIORITY_SHORT[task.priority] && (
          <span title={PRIORITY_LABEL[task.priority]} className={cn(task.priority === 'urgent' && 'text-danger')}>
            {PRIORITY_SHORT[task.priority]}
          </span>
        )}
        {onMove && (
          <span
            className="-my-1 -mr-1 shrink-0 pointer-coarse:-my-3 pointer-coarse:-mr-2"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
          >
            <Menu
              align="end"
              items={moveItems}
              trigger={(p) => (
                <Button
                  {...p}
                  ref={p.ref as never}
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('taskActions')}
                  className="opacity-100 aria-expanded:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              )}
            />
          </span>
        )}
      </div>

      <p className={cn('text-sm leading-snug break-words text-ink', column?.isDone && 'text-muted line-through decoration-subtle/60')}>{task.title}</p>

      <LiveLine task={task} />

      <div className="flex min-h-5 items-center gap-1.5">
        {hasMeta && (
          <div className="flex min-w-0 flex-1 flex-wrap gap-1">
            {task.labels.slice(0, 3).map((l) => (
              <LabelChip key={l} label={l} />
            ))}
            {task.labels.length > 3 && <MetaChip>+{task.labels.length - 3}</MetaChip>}
            {task.dueAt && (
              <MetaChip className={cn(isOverdue(task.dueAt) && !column?.isDone && 'text-danger')} title={t('dueDate')}>
                <CalendarDays aria-hidden />
                {formatDate(task.dueAt)}
              </MetaChip>
            )}
            <SourceBadge kind={task.source.kind} />
            {workflowRuns > 0 && (
              <MetaChip title={t('workflow')}>
                <Workflow aria-label={t('workflow')} />
              </MetaChip>
            )}
            {boardName && (
              <MetaChip title={t('board', { boardName })}>
                <SquareKanban aria-hidden />
                <span className="truncate">{boardName}</span>
              </MetaChip>
            )}
          </div>
        )}
        {task.assignee && (
          <span title={actorDisplayName(task.assignee, lookup)} className="ml-auto shrink-0 self-end">
            <ActorAvatar actor={task.assignee} />
          </span>
        )}
      </div>
    </div>
  );
});
