import type { ReactNode } from 'react';
import { cn } from './cn';

export type AgentStateMeterTone = 'honey' | 'danger' | 'subtle';

export interface AgentStateMeter {
  label: ReactNode;
  detail?: ReactNode;
  percent: number;
  tone?: AgentStateMeterTone;
}

export interface AgentStateCardProps {
  chip: ReactNode;
  title: ReactNode;
  context?: ReactNode;
  children?: ReactNode;
  meter?: AgentStateMeter | null;
  actions?: ReactNode;
  footer?: ReactNode;
  label?: string;
  role?: 'status' | 'region';
  compact?: boolean;
  className?: string;
  'data-testid'?: string;
}

const METER_FILL: Record<AgentStateMeterTone, string> = { honey: 'bg-honey', danger: 'bg-danger', subtle: 'bg-subtle' };

export function AgentStateMeterBar({ label, detail, percent, tone = 'honey' }: AgentStateMeter) {
  const width = Math.min(100, Math.max(0, Math.round(percent)));
  return (
    <div data-agent-state-meter={tone}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 font-mono text-xs tabular-nums">
        <span className="min-w-0 text-muted">{label}</span>
        {detail && <span className="min-w-0 text-subtle">{detail}</span>}
      </div>
      <div aria-hidden className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-raised">
        <span className={cn('block h-full rounded-full', METER_FILL[tone])} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

export function AgentStateCard({ chip, title, context, children, meter, actions, footer, label, role = 'status', compact, className, 'data-testid': testId }: AgentStateCardProps) {
  return (
    <section role={role} aria-label={label} data-testid={testId} data-agent-state-card className={cn('space-y-2.5', className)}>
      {context && <p className="text-small text-muted [&_strong]:font-medium [&_strong]:text-ink">{context}</p>}
      <div className={cn('flex flex-col gap-2.5 rounded-lg border border-line-strong bg-bg text-sm', compact ? 'px-3 py-2.5' : 'p-3')}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {chip}
          <span className="min-w-0 flex-1 font-medium text-ink [overflow-wrap:anywhere]">{title}</span>
        </div>
        {children && <div className="text-muted [overflow-wrap:anywhere]">{children}</div>}
        {meter && <AgentStateMeterBar {...meter} />}
        {actions && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
        {footer}
      </div>
    </section>
  );
}
