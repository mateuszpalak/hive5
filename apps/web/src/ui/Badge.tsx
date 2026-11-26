import type { HTMLAttributes } from 'react';
import type { AgentStatus, PresenceStatus } from '@hive/contracts';
import { cn } from './cn';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'danger' | 'info' | 'warning';

const tones: Record<BadgeTone, string> = {
  neutral: 'bg-surface-2 text-muted',
  accent: 'bg-accent-soft text-accent-hover dark:text-accent',
  success: 'bg-success-soft text-success',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-info-soft text-info',
  warning: 'bg-accent-soft text-warning',
};

export function Badge({ tone = 'neutral', className, ...rest }: HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium', tones[tone], className)} {...rest} />;
}

/** Unread counter pill. */
export function CountBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span className={cn('inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[11px] font-semibold text-white', className)}>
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

export const STATUS_LABEL: Record<AgentStatus | PresenceStatus, string> = {
  working: 'Pracuje',
  blocked: 'Czeka na Ciebie',
  done: 'Gotowe',
  idle: 'Bezczynny',
  online: 'Dostępny',
  away: 'Zaraz wracam',
  offline: 'Niedostępny',
};

/** Coloured dot for agent status (working/blocked/done/idle) or presence (online/away/offline). */
export function StatusDot({ status, className, pulse }: { status: AgentStatus | PresenceStatus; className?: string; pulse?: boolean }) {
  return (
    <span
      title={STATUS_LABEL[status]}
      aria-label={STATUS_LABEL[status]}
      className={cn('inline-block size-2.5 shrink-0 rounded-full', statusColor[status], (pulse ?? status === 'working') && 'animate-pulse', className)}
    />
  );
}
