import type { TaskStageState, TaskStageView } from '@hive/contracts';
import type { TaskSlotProps } from '@/shell';
import { cn } from '@/ui';
import '../workflows.css';
import { useAllTaskStages } from './api';
import { taskStageMessages } from './messages';

const { t } = taskStageMessages;

type SegmentLook = 'done' | 'current' | 'empty';

const LOOK_OF_STATE: Record<TaskStageState, SegmentLook> = {
  todo: 'empty',
  skipped: 'empty',
  working: 'current',
  waiting: 'current',
  blocked: 'current',
  failed: 'current',
  stopped: 'current',
  open: 'current',
  closed: 'current',
  done: 'done',
};

const SEGMENT: Record<SegmentLook, string> = {
  done: 'bg-muted',
  current: 'bg-muted/60',
  empty: 'bg-muted/0 scale-x-0',
};

export function StageBar({ stages }: { stages: TaskStageView[] }) {
  const done = stages.filter((s) => s.state === 'done').length;
  return (
    <div
      role="img"
      aria-label={t('stagesDone', { done, count: stages.length })}
      title={stages.map(({ stage, state }) => t('ofStage', { stage: t(`stage.${stage}`), state: t(`state.${state}`) })).join('\n')}
      data-testid="task-stage-bar"
      className="flex w-full gap-0.5 pt-1.5"
    >
      {stages.map(({ stage, state }) => (
        <span key={stage} data-stage={stage} data-look={LOOK_OF_STATE[state]} className="relative h-[3px] min-w-0 flex-1 overflow-hidden bg-line-strong">
          <span className={cn('wf-segment-fill absolute inset-0 origin-left', SEGMENT[LOOK_OF_STATE[state]], state === 'working' && 'wf-segment-working')} />
        </span>
      ))}
    </div>
  );
}

export function TaskStageBar({ taskId, projectId }: TaskSlotProps) {
  const { data } = useAllTaskStages(projectId, taskId);
  return data?.length ? <StageBar stages={data} /> : null;
}
