import { createContext, useContext, useRef, type FormHTMLAttributes, type HTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { cn } from './cn';
import { EmptyStateIcon } from './EmptyState';
import { useListMotion } from './list-motion';

export const LIST_BOX = 'divide-y divide-line overflow-hidden rounded-xl border border-line';

export function ListTile({ className, children, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={cn('grid size-10 shrink-0 place-items-center rounded-lg bg-raised text-muted [&>svg]:size-5', className)} {...rest}>
      {children}
    </span>
  );
}

function RowLeading({ children }: { children: ReactNode }) {
  return <div className="grid size-10 shrink-0 place-items-center text-muted has-[>svg]:rounded-lg has-[>svg]:bg-raised [&>svg]:size-5">{children}</div>;
}

export function ListGroup({
  label,
  actions,
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLUListElement>, 'title'> & {
  label?: ReactNode;
  actions?: ReactNode;
}) {
  const rows = useRef<HTMLUListElement>(null);
  useListMotion(rows);
  const list = (
    <ul ref={rows} role="list" data-list-group className={cn(LIST_BOX, !label && !actions && className)} {...rest}>
      {children}
    </ul>
  );
  if (!label && !actions) return list;
  return (
    <section className={cn('space-y-2', className)}>
      <div className="flex min-h-control-sm items-center gap-2">
        {label && <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-muted">{label}</h2>}
        {actions && <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>}
      </div>
      {list}
    </section>
  );
}

const BoxedSections = createContext(false);

export function BoxedListSections({ children }: { children: ReactNode }) {
  return <BoxedSections.Provider value>{children}</BoxedSections.Provider>;
}

const BOXED_BODY = cn(
  'divide-y divide-line',
  '[&>[data-list-group]]:rounded-none [&>[data-list-group]]:border-0',
  '[&>[data-settings-well]]:rounded-none [&>[data-settings-well]]:bg-transparent',
  '[&>[data-list-empty]]:rounded-none [&>[data-list-empty]]:bg-transparent',
  '[&>:not([data-list-group]):not([data-settings-well]):not([data-list-empty])]:p-4',
);

export function ListSection({ title, description, actions, children, className }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  const boxed = useContext(BoxedSections);
  const hasHeader = Boolean(title || description || actions);
  if (boxed) {
    return (
      <section data-list-section="boxed" className={cn('overflow-hidden rounded-xl border border-line-strong', className)}>
        {hasHeader && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-panel px-4 py-3">
            <div className="min-w-0 flex-1 basis-60">
              {title && <h2 className="flex items-center gap-2 text-sm font-semibold [&>svg]:size-4 [&>svg]:text-muted">{title}</h2>}
              {description && <p className="mt-0.5 text-small text-pretty text-muted">{description}</p>}
            </div>
            {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
          </div>
        )}
        <div data-list-section-body className={BOXED_BODY}>
          {children}
        </div>
      </section>
    );
  }
  return (
    <section className={cn('space-y-3', className)}>
      {hasHeader && (
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1">
            {title && <h2 className="flex items-center gap-2 text-sm font-semibold [&>svg]:size-4 [&>svg]:text-muted">{title}</h2>}
            {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

type RowTarget =
  | { to: string; params?: Record<string, string>; search?: Record<string, unknown>; href?: never; onClick?: never }
  | { href: string; to?: never; params?: never; search?: never; onClick?: never }
  | { onClick: (e: MouseEvent<HTMLButtonElement>) => void; to?: never; params?: never; search?: never; href?: never }
  | { to?: never; params?: never; search?: never; href?: never; onClick?: never };

export type ListRowProps = RowTarget & {
  leading?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  titleExtra?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  actionsVisible?: boolean;
  metaBelowOnPhone?: boolean;
  selected?: boolean;
  label?: string;
  className?: string;
};

export function ListRow({ leading, title, description, titleExtra, meta, actions, actionsVisible, metaBelowOnPhone, selected, label, className, ...target }: ListRowProps) {
  const stretch =
    'outline-none after:absolute after:inset-0 after:content-[""] focus-visible:after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset';
  const titleText = <span className="truncate">{title}</span>;
  let head: ReactNode;
  if (target.to !== undefined) {
    head = (
      <Link
        to={target.to as never}
        {...(target.params ? { params: target.params as never } : {})}
        {...(target.search ? { search: target.search as never } : {})}
        aria-label={label}
        className={cn('flex min-w-0 items-center', stretch)}
      >
        {titleText}
      </Link>
    );
  } else if (target.href !== undefined) {
    head = (
      <a href={target.href} aria-label={label} className={cn('flex min-w-0 items-center', stretch)}>
        {titleText}
      </a>
    );
  } else if (target.onClick) {
    head = (
      <button type="button" onClick={target.onClick} aria-label={label} className={cn('flex min-w-0 items-center text-left', stretch)}>
        {titleText}
      </button>
    );
  } else {
    head = titleText;
  }
  const interactive = target.to !== undefined || target.href !== undefined || !!target.onClick;
  return (
    <li
      data-list-row
      aria-current={selected || undefined}
      className={cn(
        'group/row relative flex min-h-16 items-center gap-3 px-4 py-3 transition-colors duration-(--motion-exit) motion-reduce:transition-none',
        interactive && 'hover:bg-hover',
        selected && 'bg-selected',
        className,
      )}
    >
      {leading && <RowLeading>{leading}</RowLeading>}
      <div className={cn('flex min-w-0 flex-1 items-center gap-3', metaBelowOnPhone && 'max-sm:flex-col max-sm:items-start max-sm:gap-1.5')}>
        <div className={cn('min-w-0 flex-1', metaBelowOnPhone && 'max-sm:w-full')}>
          <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg">
            {head}
            {titleExtra && <span className="relative z-1 flex shrink-0 items-center gap-1.5 text-xs font-normal text-muted">{titleExtra}</span>}
          </div>
          {description && <div className="mt-0.5 truncate text-small text-muted">{description}</div>}
        </div>
        {meta && <div className={cn('relative z-1 flex shrink-0 items-center gap-2 text-small text-muted', metaBelowOnPhone && 'max-sm:max-w-full max-sm:shrink')}>{meta}</div>}
      </div>
      {actions && (
        <div
          className={cn(
            'relative z-1 flex shrink-0 items-center gap-1',
            !actionsVisible &&
              'transition-opacity duration-(--motion-exit) pointer-fine:opacity-0 pointer-fine:group-focus-within/row:opacity-100 pointer-fine:group-hover/row:opacity-100 pointer-fine:has-[[aria-expanded=true]]:opacity-100',
          )}
        >
          {actions}
        </div>
      )}
    </li>
  );
}

export function SettingRow({
  title,
  description,
  control,
  leading,
  inline,
  dimmed,
  children,
  className,
  titleId,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  leading?: ReactNode;
  inline?: boolean;
  dimmed?: boolean;
  children?: ReactNode;
  className?: string;
  titleId?: string;
}) {
  return (
    <li data-setting-row className={cn('px-4 py-2.5', dimmed && 'opacity-60', className)}>
      <div className={cn('flex min-h-control-md items-center gap-x-3 gap-y-2', !inline && 'flex-wrap')}>
        {leading && <RowLeading>{leading}</RowLeading>}
        <div className={cn('min-w-0 flex-1', !inline && 'basis-56')}>
          <div id={titleId} className="text-sm font-medium text-fg">
            {title}
          </div>
          {description && <div className="text-small text-pretty text-muted">{description}</div>}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children && <div className="mt-2 space-y-2">{children}</div>}
    </li>
  );
}

type SettingsWellProps = {
  actions?: ReactNode;
  actionsStart?: ReactNode;
  flush?: boolean;
  children?: ReactNode;
  className?: string;
};

export function SettingsWell({
  as = 'div',
  actions,
  actionsStart,
  flush,
  children,
  className,
  ...rest
}: SettingsWellProps & ({ as?: 'div' } | ({ as: 'form' } & Omit<FormHTMLAttributes<HTMLFormElement>, keyof SettingsWellProps>))) {
  const body = (
    <>
      <div className={cn(!flush && 'space-y-4 p-4')}>{children}</div>
      {(actions || actionsStart) && (
        <div data-settings-actions className="flex flex-wrap items-center justify-end gap-2 border-t border-border-faint px-4 py-3">
          {actionsStart && <div className="mr-auto flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted">{actionsStart}</div>}
          {actions}
        </div>
      )}
    </>
  );
  const cls = cn('rounded-xl bg-fill', className);
  return as === 'form' ? (
    <form data-settings-well className={cls} {...(rest as FormHTMLAttributes<HTMLFormElement>)}>
      {body}
    </form>
  ) : (
    <div data-settings-well className={cls}>
      {body}
    </div>
  );
}

export function ListEmpty({ title, children, action, icon, className }: { title?: ReactNode; children?: ReactNode; action?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div data-list-empty className={cn('flex flex-col items-center justify-center gap-3 rounded-xl border border-line px-6 py-10 text-center', className)}>
      {icon && <EmptyStateIcon small>{icon}</EmptyStateIcon>}
      {(title || children) && (
        <div className="max-w-sm">
          {title && <p className="text-[15px] leading-[22px] font-semibold text-balance text-ink">{title}</p>}
          {children && <p className={cn('text-sm text-pretty text-muted', title && 'mt-1')}>{children}</p>}
        </div>
      )}
      {action && <div className="flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
