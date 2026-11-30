import { AlertTriangle, CircleCheck, CircleHelp, OctagonAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';
import { uiMessages } from './messages';
import { formatRenewsAt, formatRenewsIn, LIMIT_LEVEL_LABEL, limitLevel, remainingPercent, type LimitLevel } from './limit-meter';

/** readable amber ink (≥ 4.5:1 in both themes); the raw warning token is tuned for chips */
const WARN_INK = 'text-[color-mix(in_oklab,var(--color-warning)_80%,var(--color-fg))]';

const FILL: Record<LimitLevel, string> = {
  plenty: 'bg-status-done',
  low: 'bg-status-blocked',
  critical: 'bg-danger',
  unknown: 'bg-transparent',
};
const INK: Record<LimitLevel, string> = {
  plenty: 'text-success',
  low: WARN_INK,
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
  /** 0..100 as reported by the provider; null = unknown */
  usedPercent: number | null;
  resetsAt?: string | null;
  now?: number;
  className?: string;
}

/**
 * One usage window as a bar of what is still left. Colour follows `limitLevel` (> 50 % green,
 * 20–50 % amber, < 20 % red) and is always doubled by an icon and the "N% left" text.
 */
export function LimitMeter({ label, usedPercent, resetsAt, now, className }: LimitMeterProps) {
  const left = remainingPercent(usedPercent);
  const level = limitLevel(left);
  const renewsIn = formatRenewsIn(resetsAt, now);
  const renewsAt = formatRenewsAt(resetsAt, now);
  const { t } = uiMessages;
  const value = left === null ? t('limit.unknown') : t('limit.left', { percent: left });
  const valueText = [
    left === null ? t('limit.unknownLimit') : t('limit.leftLevel', { percent: left, level: LIMIT_LEVEL_LABEL[level].toLowerCase() }),
    renewsIn && `${renewsIn}${renewsAt ? ` (${renewsAt})` : ''}`,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <div className={cn('space-y-1.5', className)} data-limit-level={level}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate font-medium">{label}</span>
        <span className={cn('inline-flex shrink-0 items-center gap-1 font-semibold tabular-nums [&>svg]:size-3.5 [&>svg]:self-center', INK[level])}>
          {ICON[level]}
          {value}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left ?? undefined}
        aria-valuetext={valueText}
        className="h-2 overflow-hidden rounded-full bg-surface-3"
      >
        <div
          className={cn('h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none', FILL[level])}
          style={{ width: `${left === null ? 0 : left > 0 ? Math.max(left, 2) : 0}%` }}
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
