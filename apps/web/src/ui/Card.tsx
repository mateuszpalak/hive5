import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';
import { PAGE_WIDTH, type PageWidth } from './page-width';

export function Card({ flush = false, className, ...rest }: HTMLAttributes<HTMLDivElement> & { flush?: boolean }) {
  return <div className={cn('rounded-lg border border-line-strong bg-bg', flush ? 'overflow-hidden' : 'p-3', className)} {...rest} />;
}

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
  width?: PageWidth;
  size?: 'md' | 'lg';
  className?: string;
}

export function PageHeader({ title, description, actions, back, width = 'wide', size = 'md', className }: PageHeaderProps) {
  const onOneLine = !!description && (width === 'wide' || width === 'full');
  return (
    <div data-page-header className={cn('w-full shrink-0', className)}>
      <div className={cn('mx-auto flex w-full flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-4 pb-2 sm:px-6 sm:pt-5', PAGE_WIDTH[width])}>
        <div className="flex min-w-48 flex-1 items-center gap-2 max-sm:basis-full">
          {back && (
            <span className="-ml-1.5 grid shrink-0 [&>a]:grid [&>a]:size-control-md [&>a]:place-items-center [&>a]:rounded-lg [&>a]:text-muted [&>a]:transition-colors [&>a:hover]:bg-hover [&>a:hover]:text-fg [&_svg]:size-4">
              {back}
            </span>
          )}
          <div className={cn('min-w-0 flex-1', onOneLine && 'lg:flex lg:items-baseline lg:gap-3')}>
            <h1 className={cn('truncate', onOneLine && 'lg:max-w-2/3 lg:shrink-0', size === 'lg' ? 'text-xl sm:text-2xl' : 'text-lg sm:text-xl')}>{title}</h1>
            {description && <p className={cn('mt-0.5 truncate text-sm text-muted', onOneLine && 'lg:mt-0 lg:min-w-0')}>{description}</p>}
          </div>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2 sm:ml-auto">{actions}</div>}
      </div>
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-xs border border-line-strong px-[5px] py-0.5 font-mono text-[10.5px] leading-none font-medium text-muted">{children}</kbd>;
}
