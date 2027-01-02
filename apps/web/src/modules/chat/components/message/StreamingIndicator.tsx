import type { ReactNode } from 'react';
import { ListChecks, PauseCircle } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { cn, RollingLine } from '@/ui';
import { useAgentActivity } from '../../store';
import { chatComponentMessages } from '../messages';

const { t: tr } = chatComponentMessages;

export function StreamingIndicator({
  messageId,
  withTool = true,
  paused = false,
  restart = false,
  planWaiting = false,
  drafting = false,
  avatar,
  className,
}: {
  messageId: Id;
  withTool?: boolean;
  paused?: boolean;
  restart?: boolean;
  planWaiting?: boolean;
  drafting?: boolean;
  avatar?: ReactNode;
  className?: string;
}) {
  const tool = useAgentActivity(messageId);
  const activity = withTool ? tool : null;
  const text = activity ? tr('message.usingTool', { tool: activity }) : drafting ? tr('message.drafting') : tr('message.working');
  if (planWaiting) {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-sm text-muted', className)}>
        <ListChecks className="size-4 text-waiting-ink" aria-hidden />
        {tr('message.planWaiting')}
      </span>
    );
  }
  if (paused) {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-sm text-muted', className)}>
        <PauseCircle className="size-4 text-waiting-ink" aria-hidden />
        {restart ? tr('message.restartPaused') : tr('message.limitPaused')}
      </span>
    );
  }
  return (
    <span className={cn('inline-flex max-w-full min-w-0 items-center gap-2 text-sm', className)} data-testid="agent-working">
      {avatar}
      <RollingLine id={text} className="text-shimmer font-medium">
        {text}
      </RollingLine>
    </span>
  );
}
