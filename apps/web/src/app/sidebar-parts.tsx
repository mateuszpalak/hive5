import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronDown, Plus } from 'lucide-react';
import { Button, CountBadge, cn } from '@/ui';
import { shellMessages } from './messages';

/** Building blocks for module sidebar sections (consistent look). */
export function SidebarHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="group flex items-center justify-between px-2 pb-1 text-xs font-medium text-sidebar-muted">
      <span>{children}</span>
      {action}
    </div>
  );
}

export function SidebarItem({ active, icon, label, trailing, onClick, muted }: { active?: boolean; icon?: ReactNode; label: ReactNode; trailing?: ReactNode; onClick?: () => void; muted?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 min-h-control-md rounded-lg px-2 py-0.5 text-left text-sm transition-colors',
        active ? 'bg-selected text-sidebar-ink' : 'hover:bg-hover',
        muted && !active && 'text-sidebar-muted',
      )}
    >
      {icon && <span className="flex size-5 shrink-0 items-center justify-center text-sidebar-muted [&>svg]:size-4">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </button>
  );
}

/**
 * A navigation row of a section sidebar (a sub-page, view or category of the section): a real link,
 * `aria-current="page"` when `active`. The caller decides `active` (path, `?tab=`, a view store …).
 */
export function SidebarLink({
  to,
  search,
  active,
  icon,
  label,
  count,
  onClick,
}: {
  to: string;
  search?: Record<string, unknown>;
  active: boolean;
  icon?: ReactNode;
  label: ReactNode;
  /** quiet honey counter on the right (unread, waiting, updates); hidden at 0 */
  count?: number;
  onClick?: () => void;
}) {
  return (
    <Link
      to={to as never}
      {...(search ? { search: search as never } : {})}
      {...(onClick ? { onClick } : {})}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex w-full items-center gap-2 min-h-control-md rounded-lg px-2 py-0.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        active ? 'bg-selected text-sidebar-ink' : 'hover:bg-hover',
      )}
    >
      {icon && <span className="flex size-5 shrink-0 items-center justify-center text-sidebar-muted [&>svg]:size-4">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <CountBadge count={count} tone="quiet" /> : null}
    </Link>
  );
}

/**
 * D80: a two-line link row (a session in the Agents sidebar): the name, and below it a muted
 * detail (status, worktree). `title` is the full text for a hover (a long path).
 */
export function SidebarDetailLink({ to, active, icon, label, detail, title }: { to: string; active: boolean; icon?: ReactNode; label: ReactNode; detail?: ReactNode; title?: string }) {
  return (
    <Link
      to={to as never}
      aria-current={active ? 'page' : undefined}
      {...(title ? { title } : {})}
      className={cn(
        'flex w-full items-center gap-2 min-h-control-md rounded-lg px-2 py-1 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        active ? 'bg-selected text-sidebar-ink' : 'hover:bg-hover',
      )}
    >
      {icon && <span className="flex size-5 shrink-0 items-center justify-center text-sidebar-muted [&>svg]:size-4">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {detail && <span className="block truncate text-xs text-sidebar-muted">{detail}</span>}
      </span>
    </Link>
  );
}

/** A titled group of `SidebarLink`s: the section's own navigation (views, sub-pages, categories). */
export function SidebarNavGroup({ label, children }: { label?: ReactNode; children: ReactNode }) {
  return (
    <div>
      {label && <SidebarHeading>{label}</SidebarHeading>}
      <div className="space-y-px">{children}</div>
    </div>
  );
}

export function SidebarAddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={onClick} className="size-6 text-sidebar-muted hover:bg-hover hover:text-sidebar-ink">
      <Plus className="size-3.5" />
    </Button>
  );
}

/**
 * Keeps a long sidebar list short so every section header stays in view: the first `limit` items,
 * plus any later item that must stay visible (`keep`: the open one, a working agent …), in order.
 */
export function collapseList<T>(items: readonly T[], limit: number, keep: (item: T) => boolean = () => false): { shown: T[]; hidden: number } {
  if (items.length <= limit + 1) return { shown: [...items], hidden: 0 };
  const shown = items.filter((item, i) => i < limit || keep(item));
  return { shown, hidden: items.length - shown.length };
}

const EXPANDED_KEY = 'hive.sidebar.expanded';

/** The remembered "show all" ids; a missing, corrupt or foreign value reads as none. */
export function readExpandedIds(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]');
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((v): v is string => typeof v === 'string'));
  } catch {
    return new Set();
  }
}

function readExpanded(id: string): boolean {
  return readExpandedIds().has(id);
}

/** Per-section "show all" switch, remembered in this browser. */
export function useSidebarExpanded(id: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => readExpanded(id));
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      const list = readExpandedIds();
      if (next) list.add(id);
      else list.delete(id);
      localStorage.setItem(EXPANDED_KEY, JSON.stringify([...list]));
    } catch {
      /* storage unavailable (private mode) */
    }
  };
  return [open, toggle];
}

/** `useSidebarExpanded` for a dynamic set of lists (e.g. one per channel category): ids are `${prefix}.${key}`. */
export function useSidebarExpandedSet(prefix: string): [(key: string) => boolean, (key: string) => void] {
  const [, bump] = useState(0);
  const isExpanded = (key: string) => readExpanded(`${prefix}.${key}`);
  const toggle = (key: string) => {
    const id = `${prefix}.${key}`;
    try {
      const list = readExpandedIds();
      if (list.has(id)) list.delete(id);
      else list.add(id);
      localStorage.setItem(EXPANDED_KEY, JSON.stringify([...list]));
    } catch {
      /* storage unavailable (private mode) */
    }
    bump((n) => n + 1);
  };
  return [isExpanded, toggle];
}

/** "+6 more" / "Show less" row under a collapsed list. */
export function SidebarMore({ hidden, expanded, onToggle }: { hidden: number; expanded: boolean; onToggle: () => void }) {
  if (!expanded && hidden <= 0) return null;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="flex w-full items-center gap-2 min-h-control-md rounded-lg px-2 py-0.5 text-left text-sm text-sidebar-muted transition-colors hover:bg-hover hover:text-sidebar-fg"
    >
      <span className="flex size-5 shrink-0 items-center justify-center">
        <ChevronDown className={cn('size-4 transition-transform', expanded && 'rotate-180')} />
      </span>
      <span className="min-w-0 flex-1 truncate">{expanded ? shellMessages.t('sidebar.showLess') : shellMessages.t('sidebar.showMore', { count: hidden })}</span>
    </button>
  );
}
