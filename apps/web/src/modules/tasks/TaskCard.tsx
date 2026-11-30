import { forwardRef, type HTMLAttributes } from 'react';
import { Bot, CalendarDays, MessageSquareText, MoreHorizontal, SquareKanban, Workflow } from 'lucide-react';
import type { Task } from '@hive/contracts';
import { Button, cn, Menu, type MenuItem } from '@/ui';
import { formatDate, isOverdue } from './format';
import { ActorAvatar, LabelChip, PriorityIcon, SourceBadge, actorDisplayName, useActorLookup } from './parts';
import type { TaskAgentRun, TaskColumn } from './types';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

export interface TaskCardProps extends HTMLAttributes<HTMLDivElement> {
  task: Task;
  taskKey: string;
  columns: TaskColumn[];
  onOpen: () => void;
  onMove?: (status: string) => void;
  /** "All boards": the board this task is on */
  boardName?: string | undefined;
  dragging?: boolean;
  overlay?: boolean;
}

/** Kanban card. The whole card is the drag handle; click/Enter opens the task. */
export const TaskCard = forwardRef<HTMLDivElement, TaskCardProps>(function TaskCard({ task, taskKey, columns, onOpen, onMove, boardName, dragging, overlay, className, ...rest }, ref) {
  const lookup = useActorLookup();
  const runs = (task.context['agentRuns'] as TaskAgentRun[] | undefined) ?? [];
  const agentWorking = runs.some((r) => r.status === 'running' || r.status === 'queued');
  const hasConversation = !!task.context.conversation;
  const workflowRuns = task.links.filter((l) => l.kind === 'workflow_run').length;
  const column = columns.find((c) => c.key === task.status);
  const moveItems: MenuItem[] = [{ type: 'label', label: t('moveTo') }, ...columns.filter((c) => c.key !== task.status).map((c) => ({ label: c.name, onSelect: () => onMove?.(c.key) }))];

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      aria-label={`${taskKey}: ${task.title}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) onOpen();
      }}
      className={cn(
        'group relative cursor-grab touch-manipulation rounded-xl border border-border bg-surface p-3 text-left shadow-sm transition-shadow select-none hover:border-accent/40 hover:shadow-md focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:outline-none active:cursor-grabbing',
        dragging && 'opacity-40',
        overlay && 'rotate-1 cursor-grabbing shadow-pop ring-2 ring-accent/40',
        column?.isDone && !overlay && 'opacity-80',
        className,
      )}
      {...rest}
    >
      <div className="flex items-start gap-2">
        <PriorityIcon priority={task.priority} className="mt-0.5" />
        <p className={cn('min-w-0 flex-1 text-sm leading-snug font-medium break-words', column?.isDone && 'text-muted line-through decoration-subtle/60')}>{task.title}</p>
        {onMove && (
          // events from the menu (also from its portal) must neither open the card nor start a drag
          <span
            className="-mt-1 -mr-1 shrink-0"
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

      {task.labels.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {task.labels.slice(0, 4).map((l) => (
            <LabelChip key={l} label={l} />
          ))}
          {task.labels.length > 4 && <span className="text-[11px] text-subtle">+{task.labels.length - 4}</span>}
        </div>
      )}

      <div className="mt-2.5 flex items-center gap-2 text-xs text-subtle">
        <span className="shrink-0 font-mono text-[11px] whitespace-nowrap">{taskKey}</span>
        <SourceBadge kind={task.source.kind} className="px-1 py-0 text-[10px]" />
        {boardName && (
          <span className="inline-flex min-w-0 items-center gap-1 truncate" title={t('board', { boardName })}>
            <SquareKanban className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{boardName}</span>
          </span>
        )}
        {hasConversation && <MessageSquareText className="size-3.5" aria-label={t('fromAConversation')} />}
        {workflowRuns > 0 && <Workflow className="size-3.5" aria-label="Workflow" />}
        {agentWorking && (
          <span className="inline-flex items-center gap-1 text-status-working" title={t('anAgentIsWorking')}>
            <Bot className="size-3.5 animate-pulse" />
          </span>
        )}
        {task.dueAt && (
          <span className={cn('inline-flex items-center gap-1', isOverdue(task.dueAt) && !column?.isDone && 'text-danger')} title={t('dueDate')}>
            <CalendarDays className="size-3.5" />
            {formatDate(task.dueAt)}
          </span>
        )}
        <span className="flex-1" />
        {task.assignee && (
          <span title={actorDisplayName(task.assignee, lookup)}>
            <ActorAvatar actor={task.assignee} />
          </span>
        )}
      </div>
    </div>
  );
});
