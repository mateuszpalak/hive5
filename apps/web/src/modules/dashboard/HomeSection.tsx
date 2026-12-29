import { useId, type ReactNode } from 'react';
import { cn } from '@/ui';

export function HomeSection({ title, extra, actions, children, className }: { title: ReactNode; extra?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn('min-w-0', className)}>
      <div className="flex min-h-control-md items-center gap-2 pb-2">
        <h2 id={id} className="text-base font-semibold text-ink">
          {title}
        </h2>
        {extra}
        {actions && <span className="ml-auto flex items-center gap-1">{actions}</span>}
      </div>
      {children}
    </section>
  );
}

export function HomeEmpty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-line px-4 py-3.5 text-sm text-muted">{children}</p>;
}

export function HomeDot({ className }: { className: string }) {
  return <span aria-hidden className={cn('size-2 shrink-0 rounded-full', className)} />;
}

export const HOME_LIST = 'divide-y divide-line overflow-hidden rounded-xl border border-line bg-transparent';
