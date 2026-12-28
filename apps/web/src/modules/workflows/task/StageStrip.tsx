import { CircleAlert, CircleCheck, CircleDot, CircleMinus, CirclePause, CircleSlash, Circle, GitPullRequest, Hand, type LucideIcon } from 'lucide-react';
import type { TaskStageState, TaskStageView } from '@hive/contracts';
import { cn } from '@/ui';
import { taskStageMessages } from './messages';

const { t } = taskStageMessages;

const MARK: Record<TaskStageState, { icon: LucideIcon; className: string }> = {
  todo: { icon: Circle, className: 'text-subtle' },
  working: { icon: CircleDot, className: 'text-working' },
  waiting: { icon: Hand, className: 'text-on-waiting' },
  blocked: { icon: CirclePause, className: 'text-muted' },
  failed: { icon: CircleAlert, className: 'text-danger' },
  stopped: { icon: CircleSlash, className: 'text-muted' },
  open: { icon: GitPullRequest, className: 'text-review' },
  closed: { icon: CircleSlash, className: 'text-muted' },
  done: { icon: CircleCheck, className: 'text-done' },
  skipped: { icon: CircleMinus, className: 'text-subtle' },
};

const QUIET: ReadonlySet<TaskStageState> = new Set(['todo', 'skipped']);

export function StageStrip({ stages }: { stages: TaskStageView[] }) {
  return (
    <ol className="flex" aria-label={t('stages')} data-testid="task-stages">
      {stages.map(({ stage, state }, i) => {
        const { icon: Icon, className } = MARK[state];
        const text = t('ofStage', { stage: t(`stage.${stage}`), state: t(`state.${state}`) });
        return (
          <li key={stage} data-stage={stage} data-state={state} title={text} className="relative flex min-w-0 flex-1 flex-col items-center gap-1 text-xs">
            {i > 0 && <span aria-hidden className="absolute top-2 right-[calc(50%+0.75rem)] left-[calc(-50%+0.75rem)] h-px bg-line-strong" />}
            <Icon aria-hidden className={cn('size-4', className)} />
            <span aria-hidden className={cn('max-w-full truncate', QUIET.has(state) ? 'text-subtle' : 'text-ink')}>
              {t(`stage.${stage}`)}
            </span>
            <span className="sr-only">{text}</span>
          </li>
        );
      })}
    </ol>
  );
}
