import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-xl border border-border bg-surface', className)} {...rest} />;
}

export function CardHeader({ title, description, actions, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-start gap-3 border-b border-border px-4 py-3', className)}>
      <div className="min-w-0 flex-1">
        <h3 className="font-display text-[15px] font-bold">{title}</h3>
        {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

/** Page header used by module screens. */
export function PageHeader({ title, description, actions, icon }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; icon?: ReactNode }) {
  return (
    <div data-page-header className="flex flex-wrap items-center gap-3 border-b border-border bg-surface/85 px-4 py-3 backdrop-blur-md sm:px-6">
      {icon && <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-hover ring-1 ring-inset ring-accent/20 [&>svg]:size-[18px]">{icon}</span>}
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-xl leading-tight">{title}</h1>
        {description && <p className="truncate text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted">{children}</kbd>;
}
