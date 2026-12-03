import { useEffect, useState, type ReactNode } from 'react';
import { Laptop } from 'lucide-react';
import { formatDateParts } from '@/lib/i18n';
import { Badge, cn } from '@/ui';
import { NoDeviceHint } from './AddDevice';
import { deviceSetupMessages } from './devices.messages';

const { t } = deviceSetupMessages;

/** "12 minutes", "3 h 5 min", "less than a minute" (rounded up to the next minute, never 0). */
export function formatTimeLeft(ms: number): string {
  if (ms < 60_000) return t('left.lessThanMinute');
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return t('left.minutes', { count: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? t('left.hours', { count: hours }) : t('left.hoursMinutes', { hours, minutes: rest });
}

/** Milliseconds until `deadline` (never below 0), ticking every 15 s; null without a deadline. */
export function useTimeLeft(deadline: string | null | undefined): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!deadline) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [deadline]);
  if (!deadline) return null;
  const at = Date.parse(deadline);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** "It waits 12 minutes more (until 14:05), then it stops and you can hand it off." */
export function WaitCountdown({ deadline, short, handOff = true, className }: { deadline: string | null | undefined; short?: boolean; handOff?: boolean; className?: string }) {
  const left = useTimeLeft(deadline);
  if (left === null || !deadline) return null;
  const long = { left: formatTimeLeft(left), time: formatDateParts(deadline, { dateStyle: 'short', timeStyle: 'short' }) };
  const text = left === 0 ? t('wait.over') : short ? t('wait.leftShort', { left: formatTimeLeft(left) }) : handOff ? t('wait.left', long) : t('wait.leftNoHandoff', long);
  return (
    <span className={className} data-testid="wait-countdown">
      {text}
    </span>
  );
}

/**
 * D60 (a1), PLQ-577: one look for "waiting for a device" / "no device" wherever a run stands without
 * a runner (agent run page, chat, workflow step, automation history): a neutral surface (D15), the
 * state as a chip, the reason, the countdown to the deadline, the actions ("Hand off…" first) and,
 * when the person has no device at all, the ways to add one. Waiting for a device is not waiting for
 * a person, so the chip is `info`, never amber.
 */
export function DeviceWaitNotice({
  state,
  deadline,
  children,
  actions,
  noDevice,
  handOff = true,
  compact,
  className,
  'data-testid': testId,
}: {
  state: 'waiting' | 'blocked';
  /** the waiting run's deadline (a1: chat 30 min, workflows 24 h) */
  deadline?: string | null;
  /** the reason, one or two sentences */
  children: ReactNode;
  actions?: ReactNode;
  /** offer "Add a device" (shown only when the viewer has no device of their own) */
  noDevice?: boolean;
  /** the countdown says it can be handed off afterwards (false where there is nothing to hand off) */
  handOff?: boolean;
  /** a slimmer variant for chat */
  compact?: boolean;
  className?: string;
  'data-testid'?: string;
}) {
  return (
    <div role="status" className={cn('space-y-2 rounded-lg border border-border bg-surface-2 text-sm', compact ? 'px-3 py-2' : 'px-3 py-2.5', className)} data-testid={testId ?? 'device-wait'}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <Badge tone={state === 'waiting' ? 'info' : 'warning'}>
          {state === 'waiting' && <Laptop aria-hidden />}
          {state === 'waiting' ? t('wait.chipWaiting') : t('wait.chipBlocked')}
        </Badge>
        <div className="min-w-48 flex-1 space-y-0.5">
          <p className="[overflow-wrap:anywhere]">{children}</p>
          {state === 'waiting' && deadline && <WaitCountdown deadline={deadline} handOff={handOff} className="block text-xs text-muted" />}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>}
      {noDevice && <NoDeviceHint className="border-t border-border pt-2" />}
    </div>
  );
}
