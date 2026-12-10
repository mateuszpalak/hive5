import type { ReactNode } from 'react';
import { ListChecks, PauseCircle } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { cn } from '@/ui';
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
      <span className="text-shimmer min-w-0 truncate font-medium">{activity ? tr('message.usingTool', { tool: activity }) : drafting ? tr('message.drafting') : tr('message.working')}</span>
    </span>
  );
}
