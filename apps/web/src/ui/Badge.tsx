import type { HTMLAttributes } from 'react';
import type { AgentStatus, PresenceStatus } from '@hive/contracts';
import { cn } from './cn';

/**
 * Badge tones collapse into three calm visual variants:
 * - **neutral** (`neutral`, default) — metadata, provenance, tags, counts ("Marketplace", "Linear", "v2", skills).
 * - **accent** (`accent`) — the one thing worth noticing: yours / new / featured. Use sparingly.
 * - **status** (`success` | `warning` | `danger` | `info`) — a state that carries meaning; rendered as a quiet
 *   pill with a coloured dot (`info` = in progress / running). Don't use status tones for decoration.
 */
export type BadgeTone = 'neutral' | 'accent' | 'success' | 'danger' | 'info' | 'warning';
export type BadgeVariant = 'neutral' | 'accent' | 'status';

export function badgeVariant(tone: BadgeTone): BadgeVariant {
  return tone === 'neutral' || tone === 'accent' ? tone : 'status';
}

const base = 'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium tabular-nums whitespace-nowrap ring-1 ring-inset [&>svg]:size-3 [&:has(>svg)>[data-dot]]:hidden';

const tones: Record<BadgeTone, string> = {
  neutral: 'bg-surface-2 text-muted ring-border/70',
  accent: 'bg-accent-soft text-accent-hover ring-accent/25',
  success: 'bg-success-soft/60 text-fg/80 ring-success/20',
  danger: 'bg-danger-soft/70 text-danger ring-danger/25',
  info: 'bg-surface-2 text-fg/80 ring-border/70',
  warning: 'bg-accent-soft/70 text-fg/85 ring-warning/25',
};

const dots: Partial<Record<BadgeTone, string>> = {
  success: 'bg-success',
  danger: 'bg-danger',
  info: 'bg-status-working',
  warning: 'bg-warning',
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  /** status tones show a leading dot; pass false when the badge already has an icon */
  dot?: boolean;
}

export function Badge({ tone = 'neutral', dot, className, children, ...rest }: BadgeProps) {
  const dotClass = dots[tone];
  return (
    <span data-variant={badgeVariant(tone)} className={cn(base, tones[tone], className)} {...rest}>
      {dotClass && (dot ?? true) && <span aria-hidden data-dot className={cn('size-1.5 shrink-0 rounded-full', dotClass)} />}
      {children}
    </span>
  );
}

/** Unread counter pill (honey — unread is attention, not an error). */
export function CountBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span className={cn('inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-xs leading-none font-semibold text-accent-fg tabular-nums shadow-sm', className)}>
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
