import { useMemo } from 'react';
import { cn } from '@/ui';
import { useStatusDashboard } from '../status-bar/data';
import { barLimits } from '../status-bar/format';
import { shellMessages } from '../messages';

export function LimitMeters({ boxed = false, className }: { boxed?: boolean; className?: string }) {
  const dash = useStatusDashboard(true);
  const limits = useMemo(() => barLimits(dash.data?.limits), [dash.data?.limits]);
  if (!limits.length) return null;
  return (
    <div data-limit-meters className={cn(boxed ? 'flex gap-2' : 'flex flex-col gap-2', className)}>
      {limits.map((l) => {
        const used = l.left === null ? null : 100 - l.left;
        return (
          <div key={l.id} title={l.description} className={cn('min-w-0', boxed && 'flex-1 rounded-lg border border-line px-3 py-2.5')}>
            <div className="flex items-center justify-between gap-2 text-xs text-muted">
              <span className="truncate">{l.label}</span>
              <span className="shrink-0 font-mono tabular-nums">{l.left === null ? shellMessages.t('limits.unknown') : shellMessages.t('limits.left', { percent: l.left })}</span>
            </div>
            <div
              role="meter"
              aria-label={l.description}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={used ?? undefined}
              className={cn('h-[3px] overflow-hidden rounded-full bg-raised', boxed ? 'mt-1.5' : 'mt-1')}
            >
              {used !== null && <span className={cn('block h-full rounded-full', l.level === 'critical' ? 'bg-danger' : 'bg-honey')} style={{ width: `${used}%` }} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}
