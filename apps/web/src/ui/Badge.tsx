import { RollingNumber } from './RollingNumber';
import type { HTMLAttributes, ReactNode } from 'react';
import { CircleAlert, CircleCheck, Hand, TriangleAlert } from 'lucide-react';
import type { AgentStatus, PresenceStatus } from '@hive/contracts';
import { lazyRecord } from '@/lib/i18n';
import { cn } from './cn';
import { uiMessages } from './messages';

export type BadgeTone = 'neutral' | 'tag' | 'accent' | 'success' | 'danger' | 'info' | 'warning' | 'waiting' | 'working' | 'review' | 'idle';
export type BadgeVariant = 'tag' | 'accent' | 'status' | 'waiting';

export function badgeVariant(tone: BadgeTone): BadgeVariant {
  if (tone === 'neutral' || tone === 'tag') return 'tag';
  if (tone === 'accent' || tone === 'waiting') return tone;
  return 'status';
}

const base =
  'inline-flex h-5 items-center gap-[5px] rounded-xs px-[7px] text-xs font-medium tabular-nums whitespace-nowrap [&>svg]:size-3 [&>svg]:shrink-0 [&:has(>svg:not([data-dot]))>[data-dot]]:hidden';

const STATUS = 'border border-line-strong text-ink';
const tones: Record<BadgeTone, string> = {
  neutral: 'border border-line text-muted',
  tag: 'border border-line text-muted',
  accent: 'bg-honey-tint text-accent-hover',
  success: STATUS,
  danger: STATUS,
  info: STATUS,
  warning: STATUS,
  working: STATUS,
  review: STATUS,
  idle: STATUS,
  waiting: 'bg-waiting text-on-waiting',
};

function Dot({ className }: { className: string }) {
  return <span data-dot aria-hidden className={cn('size-1.5 shrink-0 rounded-full', className)} />;
}

const marks: Partial<Record<BadgeTone, ReactNode>> = {
  success: <CircleCheck data-dot aria-hidden className="text-done" />,
  danger: <CircleAlert data-dot aria-hidden className="text-danger" />,
  warning: <TriangleAlert data-dot aria-hidden className="text-muted" />,
  waiting: <Hand data-dot aria-hidden />,
  info: <Dot className="bg-working" />,
  working: <Dot className="bg-working" />,
  review: <Dot className="bg-review" />,
  idle: <Dot className="bg-idle" />,
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  dot?: boolean;
}

export function Badge({ tone = 'neutral', dot, className, children, ...rest }: BadgeProps) {
  const mark = marks[tone];
  return (
    <span data-variant={badgeVariant(tone)} data-tone={tone} className={cn(base, tones[tone], className)} {...rest}>
      {mark && (dot ?? true) && mark}
      {children}
    </span>
  );
}

export function CountBadge({ count, tone = 'solid', className }: { count: number; tone?: 'solid' | 'quiet'; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      className={cn(
        'inline-flex items-center justify-center rounded-full leading-none tabular-nums',
        tone === 'quiet' ? 'h-4 min-w-4 bg-accent-soft px-1 font-mono text-xs font-medium text-accent-hover' : 'h-4 min-w-4 bg-honey px-1 font-mono text-xs font-semibold text-on-honey',
        className,
      )}
    >
      <RollingNumber value={Math.min(count, 100)} label={count > 99 ? '99+' : String(count)} />
    </span>
  );
}

const statusColor: Record<AgentStatus | PresenceStatus, string> = {
  working: 'bg-working',
  blocked: 'bg-honey',
  done: 'bg-done',
  idle: 'bg-idle',
  online: 'bg-done',
  away: 'bg-honey',
  offline: 'bg-idle',
};

export const STATUS_LABEL: Readonly<Record<AgentStatus | PresenceStatus, string>> = lazyRecord(['working', 'blocked', 'done', 'idle', 'online', 'away', 'offline'], (s) => uiMessages.t(`status.${s}`));

export function StatusDot({ status, className, pulse }: { status: AgentStatus | PresenceStatus; className?: string; pulse?: boolean }) {
  return (
    <span
      title={STATUS_LABEL[status]}
      aria-label={STATUS_LABEL[status]}
      className={cn('inline-block size-2 shrink-0 rounded-full', statusColor[status], (pulse ?? status === 'working') && 'animate-pulse', className)}
    />
  );
}
