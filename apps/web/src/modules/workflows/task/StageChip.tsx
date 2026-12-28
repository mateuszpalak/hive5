import type { TaskCurrentStage, TaskStageState } from '@hive/contracts';
import type { TaskSlotProps } from '@/shell';
import { Badge, type BadgeTone } from '@/ui';
import { useTaskStage } from './api';
import { taskStageMessages } from './messages';

const { t } = taskStageMessages;

const STATE_TONE: Record<TaskStageState, BadgeTone> = {
  todo: 'neutral',
  working: 'working',
  waiting: 'waiting',
  blocked: 'warning',
  failed: 'danger',
  stopped: 'neutral',
  open: 'review',
  closed: 'neutral',
  done: 'success',
  skipped: 'neutral',
};

function aloneText(state: TaskStageState): string {
  switch (state) {
    case 'waiting':
    case 'failed':
    case 'blocked':
      return t(`alone.${state}`);
    default:
      return t('alone.working');
  }
}

export function StageChip({ current }: { current: TaskCurrentStage }) {
  const { stage, state } = current;
  const text = stage ? t('ofStage', { stage: t(`stage.${stage}`), state: state === 'waiting' ? t('short.waiting') : t(`state.${state}`) }) : aloneText(state);
  return (
    <Badge tone={STATE_TONE[state]} data-testid="task-stage">
      {text}
    </Badge>
  );
}

export function TaskStageChip({ taskId, projectId }: TaskSlotProps) {
  const { data } = useTaskStage(projectId, taskId);
  if (!data) return null;
  return (
    <div className="flex min-w-0 pt-0.5">
      <StageChip current={data} />
    </div>
  );
}
