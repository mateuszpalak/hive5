import type { FormHTMLAttributes, HTMLAttributes, MouseEvent, ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { cn } from './cn';

/**
 * A grouped list (D69, docs/DESIGN.md "Grouped lists"): row-shaped data (definitions, runs,
 * documents, devices, tokens, members…) sits in one container instead of a card per item: radius 12,
 * a very faint fill (`bg-fill`, the ink at ~3 %), no shadow, rows separated by hairlines
 * (`border-border-faint`). Rows are `ListRow`s. `label` puts a small muted heading above the group.
 */
export function ListGroup({
  label,
  actions,
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLUListElement>, 'title'> & {
  /** a small muted heading above the group (e.g. "Installed", a project name) */
  label?: ReactNode;
  /** small actions at the right of the heading */
  actions?: ReactNode;
}) {
  const list = (
    <ul role="list" data-list-group className={cn('divide-y divide-border-faint overflow-hidden rounded-xl bg-fill', !label && !actions && className)} {...rest}>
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

/**
 * A titled block around a grouped list (D69): the title (an icon may lead it), one muted line and
 * small actions above the `ListGroup` / `ListEmpty` it wraps, instead of a card header. The heading
 * starts at the list's left edge.
 */
export function ListSection({ title, description, actions, children, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('space-y-3', className)}>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold [&>svg]:size-4 [&>svg]:text-muted">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** where a row leads: a route (`to` + `params` / `search`), a plain `href`, or a click handler */
type RowTarget =
  | { to: string; params?: Record<string, string>; search?: Record<string, unknown>; href?: never; onClick?: never }
  | { href: string; to?: never; params?: never; search?: never; onClick?: never }
  | { onClick: (e: MouseEvent<HTMLButtonElement>) => void; to?: never; params?: never; search?: never; href?: never }
  | { to?: never; params?: never; search?: never; href?: never; onClick?: never };

export type ListRowProps = RowTarget & {
  /** a 32 px icon tile, avatar or mascot before the text */
  leading?: ReactNode;
  /** the row's name: 13 px, medium */
  title: ReactNode;
  /** the second, muted line (one line, truncated) */
  description?: ReactNode;
  /** small things after the title on the same line (a version, a chip) */
  titleExtra?: ReactNode;
  /** always visible trailing meta: chips, a time, a count */
  meta?: ReactNode;
  /** row actions ("…", buttons): shown on hover / focus with a mouse, always on touch */
  actions?: ReactNode;
  /** keep the actions visible with a mouse too (a primary action such as "Run") */
  actionsVisible?: boolean;
  /** the selected row (`bg-selected`) */
  selected?: boolean;
  /** an accessible name for the row's link / button when the title is not plain text */
  label?: string;
  className?: string;
};

/**
 * One row of a `ListGroup`: ~48 px, a 32 px leading tile, the title and a muted second line,
 * trailing meta and actions. Hover is the `bg-hover` overlay. When the row opens something (`to`,
 * `href` or `onClick`), its title becomes a real link or button whose hit area stretches over the
 * whole row; the meta and actions sit above it, so nothing interactive is nested inside the link.
 */
export function ListRow({ leading, title, description, titleExtra, meta, actions, actionsVisible, selected, label, className, ...target }: ListRowProps) {
  // the stretched hit area: the link / button covers the row, its focus ring is drawn on the row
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
        'group/row relative flex min-h-12 items-center gap-3 px-4 py-2 transition-colors duration-(--motion-exit) motion-reduce:transition-none',
        interactive && 'hover:bg-hover',
        selected && 'bg-selected',
        className,
      )}
    >
      {leading && <div className="grid size-8 shrink-0 place-items-center [&>svg]:size-4">{leading}</div>}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg">
          {head}
          {titleExtra && <span className="relative z-1 flex shrink-0 items-center gap-1.5 text-xs font-normal text-muted">{titleExtra}</span>}
        </div>
        {description && <div className="truncate text-xs text-muted">{description}</div>}
      </div>
      {meta && <div className="relative z-1 flex shrink-0 items-center gap-2 text-xs text-muted">{meta}</div>}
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

/**
 * One setting in a `ListGroup` (D69, docs/DESIGN.md "Settings sections"): the label (13 px, medium),
 * an optional muted hint that wraps (a setting's explanation is not cut off like a row's second
 * line), the control (a `Switch`, a `Select`, a button) on the right. `children` go under the text,
 * full width (a sub-option, a status line). `dimmed` greys a row whose master switch is off.
 */
export function SettingRow({
  title,
  description,
  control,
  leading,
  dimmed,
  children,
  className,
  titleId,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  leading?: ReactNode;
  dimmed?: boolean;
  children?: ReactNode;
  className?: string;
  /** an id for the label, so a control can point at it (`aria-labelledby`) */
  titleId?: string;
}) {
  return (
    <li data-setting-row className={cn('px-4 py-2.5', dimmed && 'opacity-60', className)}>
      {/* a wide control (a segmented picker) wraps under the text on a phone instead of squeezing it */}
      <div className="flex min-h-control-md flex-wrap items-center gap-x-3 gap-y-2">
        {leading && <div className="grid size-8 shrink-0 place-items-center [&>svg]:size-4">{leading}</div>}
        <div className="min-w-0 flex-1 basis-56">
          <div id={titleId} className="text-sm font-medium text-fg">
            {title}
          </div>
          {description && <div className="text-xs text-pretty text-muted">{description}</div>}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children && <div className="mt-2 space-y-2">{children}</div>}
    </li>
  );
}

type SettingsWellProps = {
  /** the section's actions (Undo / Reset ghost, other outline, Save primary), right-aligned in the footer row */
  actions?: ReactNode;
  /** the far left of the footer row: a destructive action (Disconnect) or a short status ("Unsaved changes", "Updated …") */
  actionsStart?: ReactNode;
  /** no padding around the body, for a body that pads itself (a nested list with its own rows) */
  flush?: boolean;
  children?: ReactNode;
  className?: string;
};

/**
 * The faint well of a Settings section's form (D69, docs/DESIGN.md "Settings sections"): radius 12,
 * `bg-fill`, the fields padded inside, and the section's actions as the well's footer row under a
 * `border-border-faint` hairline. Every Settings section with an actions row uses it, so the row looks
 * the same in every panel. `as="form"` makes the well the form (Enter submits, a submit button in
 * `actions` works); other props go to the form.
 */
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

/**
 * The empty state inside a list (D69): one sentence and at most one button, centred in the same
 * faint well as a `ListGroup` (radius 12), like a code editor's "No Automations Yet". Big first-run empties
 * that are a brand moment keep `EmptyState` (Nunito, plush art).
 */
export function ListEmpty({ children, action, icon, className }: { children: ReactNode; action?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div data-list-empty className={cn('flex flex-col items-center justify-center gap-3 rounded-xl bg-fill px-6 py-12 text-center', className)}>
      {icon && <div className="text-subtle [&>svg]:size-5">{icon}</div>}
      <p className="max-w-sm text-sm text-pretty text-muted">{children}</p>
      {action}
    </div>
  );
}
