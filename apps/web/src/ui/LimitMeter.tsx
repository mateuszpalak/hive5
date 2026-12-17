import { AlertTriangle, CircleCheck, CircleHelp, OctagonAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';
import { uiMessages } from './messages';
import { currentUsedPercent, formatRenewsAt, formatRenewsIn, LIMIT_LEVEL_LABEL, limitLevel, remainingPercent, type LimitLevel } from './limit-meter';

const FILL: Record<LimitLevel, string> = {
  plenty: 'bg-honey',
  low: 'bg-honey',
  critical: 'bg-danger',
  unknown: 'bg-transparent',
};
const INK: Record<LimitLevel, string> = {
  plenty: 'text-muted',
  low: 'text-ink',
  critical: 'text-danger',
  unknown: 'text-muted',
};
const ICON: Record<LimitLevel, ReactNode> = {
  plenty: <CircleCheck aria-hidden />,
  low: <AlertTriangle aria-hidden />,
  critical: <OctagonAlert aria-hidden />,
  unknown: <CircleHelp aria-hidden />,
};

export interface LimitMeterProps {
  label: string;
  usedPercent: number | null;
  resetsAt?: string | null;
  now?: number;
  className?: string;
}

export function LimitMeter({ label, usedPercent, resetsAt, now, className }: LimitMeterProps) {
  const left = remainingPercent(currentUsedPercent(usedPercent, resetsAt, now));
  const level = limitLevel(left);
  const used = left === null ? null : 100 - left;
  const renewsIn = formatRenewsIn(resetsAt, now);
  const renewsAt = formatRenewsAt(resetsAt, now);
  const { t } = uiMessages;
  const value = used === null ? t('limit.unknown') : t('limit.used', { percent: used });
  const valueText = [
    used === null ? t('limit.unknownLimit') : t('limit.usedLevel', { percent: used, level: LIMIT_LEVEL_LABEL[level].toLowerCase() }),
    renewsIn && `${renewsIn}${renewsAt ? ` (${renewsAt})` : ''}`,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <div className={cn('space-y-1.5', className)} data-limit-level={level}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate font-medium">{label}</span>
        <span className={cn('inline-flex shrink-0 items-center gap-1 font-mono text-xs font-medium tabular-nums [&>svg]:size-3 [&>svg]:self-center', INK[level])}>
          {ICON[level]}
          {value}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used ?? undefined}
        aria-valuetext={valueText}
        className="h-[3px] overflow-hidden rounded-[2px] bg-raised"
      >
        <div
          className={cn('h-full rounded-[2px] transition-[width] duration-500 ease-out motion-reduce:transition-none', FILL[level])}
          style={{ width: `${used === null ? 0 : used > 0 ? Math.max(used, 2) : 0}%` }}
        />
      </div>
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted tabular-nums">
        <span className={cn(level === 'low' || level === 'critical' ? INK[level] : undefined)}>{LIMIT_LEVEL_LABEL[level]}</span>
        {renewsIn && (
          <span title={renewsAt || undefined}>
            {renewsIn}
            {renewsAt && <span className="text-subtle"> · {renewsAt}</span>}
          </span>
        )}
      </p>
    </div>
  );
}
