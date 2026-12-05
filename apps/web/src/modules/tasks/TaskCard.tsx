import { forwardRef, type HTMLAttributes } from 'react';
import { Bot, CalendarDays, MessageSquareText, MoreHorizontal, SquareKanban, Workflow } from 'lucide-react';
import type { Task } from '@hive/contracts';
import { Button, cn, Menu, type MenuItem } from '@/ui';
import { formatDate, isOverdue } from './format';
import { ActorAvatar, LabelChip, MetaChip, PriorityIcon, SourceBadge, actorDisplayName, useActorLookup } from './parts';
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

/** Kanban card. The whole card is the drag handle; click/Enter opens the task. Labels, due date, source and board are small chips. */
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
        // D68: a quiet card, flat at rest (faint stroke, no shadow); the pointer adds the stronger stroke and the hover overlay; only the drag overlay floats
        'group relative cursor-grab touch-manipulation rounded-xl border border-border-faint bg-surface px-3 py-2.5 text-left transition-colors duration-(--motion-normal) ease-sharp select-none hover:border-border-strong hover:bg-[linear-gradient(var(--color-hover),var(--color-hover))] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing motion-reduce:transition-none',
        dragging && 'opacity-40',
        overlay && 'cursor-grabbing border-border-strong shadow-lifted',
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
            className="-mt-1 -mr-1 shrink-0 pointer-coarse:-my-2.5 pointer-coarse:-mr-2"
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

      {(task.labels.length > 0 || task.dueAt || task.source.kind !== 'hive' || boardName) && (
        <div className="mt-2 flex flex-wrap gap-1">
          {task.labels.slice(0, 4).map((l) => (
            <LabelChip key={l} label={l} />
          ))}
          {task.labels.length > 4 && <MetaChip>+{task.labels.length - 4}</MetaChip>}
          {task.dueAt && (
            <MetaChip className={cn(isOverdue(task.dueAt) && !column?.isDone && 'text-danger')} title={t('dueDate')}>
              <CalendarDays aria-hidden />
              {formatDate(task.dueAt)}
            </MetaChip>
          )}
          <SourceBadge kind={task.source.kind} className="h-5 border border-border-faint bg-fill py-0 ring-0" />
          {boardName && (
            <MetaChip title={t('board', { boardName })}>
              <SquareKanban aria-hidden />
              <span className="truncate">{boardName}</span>
            </MetaChip>
          )}
        </div>
      )}

      <div className="mt-2 flex h-5 items-center gap-2 text-xs text-subtle">
        <span className="shrink-0 font-mono whitespace-nowrap">{taskKey}</span>
        {hasConversation && <MessageSquareText className="size-3.5" aria-label={t('fromAConversation')} />}
        {workflowRuns > 0 && <Workflow className="size-3.5" aria-label={t('workflow')} />}
        {agentWorking && (
          <span className="inline-flex items-center gap-1 text-status-working" title={t('anAgentIsWorking')}>
            <Bot className="size-3.5 animate-pulse" />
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
