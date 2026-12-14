import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export type BannerTone = 'danger' | 'warning' | 'neutral';

export interface BannerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  tone?: BannerTone;
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}

export function Banner({ tone = 'neutral', icon, title, children, action, className, ...rest }: BannerProps) {
  return (
    <div role="status" data-banner={tone} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-raised px-4 py-2.5 text-sm', className)} {...rest}>
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-2.5">
        {icon ?? (tone === 'danger' && <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-danger" />)}
        <div className="min-w-0">
          {title && <p className="font-medium text-balance text-ink">{title}</p>}
          {children && <div className={cn('max-w-[75ch] text-pretty', title ? 'text-muted' : 'text-ink')}>{children}</div>}
        </div>
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}
