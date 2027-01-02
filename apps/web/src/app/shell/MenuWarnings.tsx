import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { TriangleAlert, WifiOff } from 'lucide-react';
import { useWsStatus } from '@/lib/hooks';
import { cn } from '@/ui';
import { shellMessages } from '../messages';
import { useStatusDashboard } from '../status-bar/data';
import { barLimits } from '../status-bar/format';
import { WARN_INK } from '../status-bar/BarItem';

const WARNING_ROW = 'flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 text-sm';

export function ConnectionWarning() {
  const status = useWsStatus();
  if (status === 'open') return null;
  return (
    <p role="status" className={cn(WARNING_ROW, 'text-danger')}>
      <WifiOff className="size-4 shrink-0 animate-pulse motion-reduce:animate-none" aria-hidden />
      <span className="min-w-0 truncate">{shellMessages.t('sidebar.reconnecting')}</span>
    </p>
  );
}

export function LimitWarning() {
  const limits = useStatusDashboard(true).data?.limits;
  const runningOut = useMemo(() => barLimits(limits).filter((l) => l.level === 'critical'), [limits]);
  return runningOut.map((l) => (
    <Link
      key={l.id}
      to={'/settings' as never}
      search={{ tab: 'ai-accounts' } as never}
      title={l.description}
      aria-label={l.description}
      data-limit-warning={l.id}
      className={cn(
        WARNING_ROW,
        'transition-colors hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch',
      )}
    >
      <TriangleAlert className={cn('size-4 shrink-0', WARN_INK)} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{shellMessages.t('limits.runningOut', { name: l.short })}</span>
      <span className="shrink-0 text-xs text-muted tabular-nums">{l.used}%</span>
    </Link>
  ));
}
