import { forwardRef, useId, type HTMLAttributes } from 'react';
import { CalendarDays, MessageSquare, MoreHorizontal, SquareKanban, Workflow, type LucideIcon } from 'lucide-react';
import type { Task, TaskPriority } from '@hive/contracts';
import { ModuleSlot } from '@/shell';
import { Button, cn, Menu, type MenuItem } from '@/ui';
import { cardLive, formatDate, isOverdue, PRIORITY_LABEL } from './format';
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

const LIVE_DOT = { waiting: 'bg-honey', working: 'bg-working' } as const;

const CARD_PRIORITIES: ReadonlySet<TaskPriority> = new Set(['urgent', 'high']);

function OriginIcon({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <span role="img" aria-label={label} title={label} className="shrink-0">
      <Icon aria-hidden className="size-3.5" />
    </span>
  );
}

function LiveLine({ task }: { task: Task }) {
  const live = cardLive(task);
  if (!live) return null;
  const text = live.tone === 'waiting' ? t('card.waiting') : t('card.working', { name: live.agentName ?? '' });
  return (
    <p className={cn('flex min-w-0 items-center gap-1.5 text-small', live.tone === 'waiting' ? 'text-on-waiting' : 'text-muted')}>
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', LIVE_DOT[live.tone], live.tone === 'working' && 'motion-safe:animate-pulse')} />
      <span className="truncate">{text}</span>
    </p>
  );
}

export const TaskCard = forwardRef<HTMLDivElement, TaskCardProps>(function TaskCard(
  { task, taskKey, columns, onOpen, onMove, boardName, dragging, overlay, selected, className, 'aria-describedby': describedBy, ...rest },
  ref,
) {
  const edgeId = useId();
  const lookup = useActorLookup();
  const hasWorkflowRun = task.links.some((l) => l.kind === 'workflow_run');
  const column = columns.find((c) => c.key === task.status);
  const moveItems: MenuItem[] = [{ type: 'label', label: t('moveTo') }, ...columns.filter((c) => c.key !== task.status).map((c) => ({ label: c.name, onSelect: () => onMove?.(c.key) }))];
  const showsEdge = !column?.isDone;
  const hasMeta = task.labels.length > 0 || !!task.dueAt || task.source.kind !== 'hive' || !!boardName;

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      aria-label={`${taskKey}: ${task.title}`}
      aria-current={selected || undefined}
      aria-describedby={[showsEdge && edgeId, describedBy].filter(Boolean).join(' ') || undefined}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) onOpen();
      }}
      className={cn(
        'group relative flex cursor-grab touch-manipulation flex-col gap-1 rounded-md border bg-panel px-2.5 py-2 text-left transition-colors duration-(--motion-normal) ease-sharp select-none hover:border-line-strong hover:bg-[linear-gradient(var(--color-selected),var(--color-selected))] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing motion-reduce:transition-none',
        selected ? 'border-line-strong bg-[linear-gradient(var(--color-selected),var(--color-selected))]' : 'border-line',
        dragging && 'opacity-40',
        overlay && 'cursor-grabbing border-line-strong shadow-float',
        className,
      )}
      {...rest}
    >
      <div className="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-subtle">
        <span className="shrink-0 font-mono whitespace-nowrap">{taskKey}</span>
        {CARD_PRIORITIES.has(task.priority) && (
          <span title={t('priority')} className={cn('shrink-0 font-medium', task.priority === 'urgent' ? 'text-danger' : 'text-muted')}>
            {PRIORITY_LABEL[task.priority]}
          </span>
        )}
        {task.context.conversation && <OriginIcon icon={MessageSquare} label={t('fromAConversation')} />}
        {hasWorkflowRun && <OriginIcon icon={Workflow} label={t('hasWorkflow')} />}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {onMove && (
            <span
              className="-my-1 shrink-0 pointer-coarse:-my-3"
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
          {task.assignee && (
            <span title={actorDisplayName(task.assignee, lookup)}>
              <ActorAvatar actor={task.assignee} />
            </span>
          )}
        </span>
      </div>

      <p className="text-sm leading-snug break-words text-ink">{task.title}</p>

      <LiveLine task={task} />
      <ModuleSlot name="task.card" props={{ taskId: task.id, projectId: task.projectId }} />

      {hasMeta && (
        <div className="flex min-w-0 flex-wrap gap-1 pt-0.5">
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
          {boardName && (
            <MetaChip title={t('board', { boardName })}>
              <SquareKanban aria-hidden />
              <span className="truncate">{boardName}</span>
            </MetaChip>
          )}
        </div>
      )}

      {showsEdge && (
        <div id={edgeId} className="pointer-events-none absolute -inset-px flex items-end overflow-hidden rounded-[inherit] *:pointer-events-auto">
          <ModuleSlot name="task.card.edge" props={{ taskId: task.id, projectId: task.projectId }} />
        </div>
      )}
    </div>
  );
});
