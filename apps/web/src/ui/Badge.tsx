import type { HTMLAttributes, ReactNode } from 'react';
import { CircleAlert, CircleCheck, Hand, TriangleAlert } from 'lucide-react';
import type { AgentStatus, PresenceStatus } from '@hive/contracts';
import { lazyRecord } from '@/lib/i18n';
import { cn } from './cn';
import { uiMessages } from './messages';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'danger' | 'info' | 'warning' | 'waiting';
export type BadgeVariant = 'neutral' | 'accent' | 'status';

export function badgeVariant(tone: BadgeTone): BadgeVariant {
  return tone === 'neutral' || tone === 'accent' ? tone : 'status';
}

const base =
  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium tabular-nums whitespace-nowrap ring-1 ring-inset [&>svg]:size-3 [&>svg]:shrink-0 [&:has(>svg:not([data-dot]))>[data-dot]]:hidden';

const tones: Record<BadgeTone, string> = {
  neutral: 'bg-surface-2 text-muted ring-border/70',
  accent: 'bg-accent-soft text-accent-hover ring-accent/25',
  success: 'bg-surface text-fg/85 ring-border',
  danger: 'bg-surface text-danger ring-danger/30',
  info: 'bg-surface text-fg/85 ring-border',
  warning: 'bg-surface text-fg/85 ring-border',
  waiting: 'bg-waiting-soft text-waiting-ink ring-status-blocked/35',
};

const marks: Partial<Record<BadgeTone, ReactNode>> = {
  success: <CircleCheck data-dot aria-hidden className="text-success" />,
  danger: <CircleAlert data-dot aria-hidden />,
  warning: <TriangleAlert data-dot aria-hidden className="text-muted" />,
  waiting: <Hand data-dot aria-hidden />,
  info: <span data-dot aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-working" />,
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
        tone === 'quiet' ? 'h-4 min-w-4 bg-accent-soft px-1 text-xs font-medium text-accent-hover' : 'h-5 min-w-5 bg-accent px-1.5 text-xs font-semibold text-accent-fg shadow-sm',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

const statusColor: Record<AgentStatus | PresenceStatus, string> = {
  working: 'bg-status-working',
  blocked: 'bg-status-blocked',
  done: 'bg-status-done',
  idle: 'bg-status-idle',
  online: 'bg-success',
  away: 'bg-status-blocked',
  offline: 'bg-status-idle',
};

export const STATUS_LABEL: Readonly<Record<AgentStatus | PresenceStatus, string>> = lazyRecord(['working', 'blocked', 'done', 'idle', 'online', 'away', 'offline'], (s) => uiMessages.t(`status.${s}`));

export function StatusDot({ status, className, pulse }: { status: AgentStatus | PresenceStatus; className?: string; pulse?: boolean }) {
  return (
    <span
      title={STATUS_LABEL[status]}
      aria-label={STATUS_LABEL[status]}
      className={cn('inline-block size-2.5 shrink-0 rounded-full', statusColor[status], (pulse ?? status === 'working') && 'animate-pulse', className)}
    />
  );
}
