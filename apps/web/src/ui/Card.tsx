import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';
import { PAGE_WIDTH, type PageWidth } from './page-width';

export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-xl border border-border bg-surface', className)} {...rest} />;
}

export function CardHeader({ title, description, actions, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-start gap-3 border-b border-border px-4 py-3', className)}>
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

export interface PageHeaderProps {
  title: ReactNode;
  /** one short muted line under the title */
  description?: ReactNode;
  /** the screen's main action (and its "…" menu), on the right */
  actions?: ReactNode;
  /** a back link before the title on a detail page (a `Link` around an `ArrowLeft`), never a decorative icon */
  back?: ReactNode;
  /** the max width of the content below, so the title lines up with the tabs, toolbar and list (default `wide`) */
  width?: PageWidth;
  className?: string;
}

/**
 * The header of a section screen (docs/DESIGN.md "Page header"): the title with one muted line under
 * it and the screen's main action on the right, flat on the content plane (no band, no border, no
 * icon tile: the sidebar already shows the section's icon). It shares the content's max width, so the
 * title starts at the same left edge as the tabs, the toolbar and the list.
 */
export function PageHeader({ title, description, actions, back, width = 'wide', className }: PageHeaderProps) {
  return (
    <div data-page-header className={cn('w-full shrink-0', className)}>
      {/* the padding sits inside the max width, like the content's `mx-auto max-w-* p-4 sm:p-6` */}
      <div className={cn('mx-auto flex w-full flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-4 pb-3 sm:px-6 sm:pt-6 sm:pb-4', PAGE_WIDTH[width])}>
        <div className="flex min-w-48 flex-1 items-center gap-2">
          {back && (
            <span className="-ml-1.5 grid shrink-0 [&>a]:grid [&>a]:size-control-md [&>a]:place-items-center [&>a]:rounded-lg [&>a]:text-muted [&>a]:transition-colors [&>a:hover]:bg-hover [&>a:hover]:text-fg [&_svg]:size-4">
              {back}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg sm:text-xl">{title}</h1>
            {description && <p className="mt-0.5 truncate text-sm text-muted">{description}</p>}
          </div>
        </div>
        {actions && <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted">{children}</kbd>;
}
