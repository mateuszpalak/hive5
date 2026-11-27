import { useEffect, useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { Ellipsis, Menu as MenuIcon, Search, Settings, SquarePen } from 'lucide-react';
import type { NavItem } from '@/module-api';
import { openCommandPalette } from '@/lib/commands';
import { Button, CountBadge, cn } from '@/ui';
import { navItems } from './modules';

/** desktop: reached from the user menu in the sidebar footer */
const SETTINGS: NavItem = { to: '/settings', label: 'Ustawienia', icon: Settings, order: 1000, sidebar: false };
export const allNavItems: NavItem[] = [...navItems, SETTINGS];

/** items of the desktop sidebar's main navigation (chat and settings are reached from the sidebar itself, PLQ-408) */
export function sidebarNavItems(items: NavItem[]): NavItem[] {
  return items.filter((item) => item.sidebar !== false);
}
const SIDEBAR_NAV_ITEMS = sidebarNavItems(allNavItems);

function useActive(to: string): boolean {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return pathname === to || pathname.startsWith(`${to}/`);
}

function Badge({ item }: { item: NavItem }) {
  const count = item.useBadge?.() ?? 0;
  return <CountBadge count={count} className="h-[18px] min-w-[18px] px-1" />;
}

function SidebarNavLink({ item }: { item: NavItem }) {
  const active = useActive(item.to);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      className={cn(
        'flex items-center gap-2 rounded-md px-2 py-1 text-sm transition-colors',
        active ? 'bg-sidebar-active text-white' : 'text-sidebar-fg hover:bg-sidebar-hover',
      )}
    >
      <Icon className={cn('size-4 shrink-0', active ? 'text-white' : 'text-sidebar-muted')} />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.useBadge && <Badge item={item} />}
    </Link>
  );
}

/**
 * Main app navigation (Pulpit, Zadania, Workflow, …) at the bottom of the left sidebar, above the user.
 * Czat and Ustawienia are left out: the conversation sections above and the user menu below cover them.
 * On phones the bottom bar carries the full list, so the drawer keeps its height for conversations.
 */
export function SidebarNav() {
  if (SIDEBAR_NAV_ITEMS.length === 0) return null;
  return (
    <nav aria-label="Nawigacja" className="hidden space-y-px border-t border-white/10 px-2 pt-2 pb-1.5 md:block">
      {SIDEBAR_NAV_ITEMS.map((item) => (
        <SidebarNavLink key={item.to} item={item} />
      ))}
    </nav>
  );
}

/** Phone-only header with the sidebar drawer button (desktop navigation lives in the sidebar). */
export function TopNav({ onOpenSidebar }: { onOpenSidebar: () => void }) {
  return (
    <header className="titlebar-pad flex h-12 shrink-0 items-center gap-1 border-b border-border bg-surface px-2 safe-area-pad md:hidden">
      <Button variant="ghost" size="icon" aria-label="Menu" onClick={onOpenSidebar}>
        <MenuIcon className="size-5" />
      </Button>
      <div className="flex-1" />
      <Button variant="ghost" size="icon" aria-label="Szukaj" onClick={() => openCommandPalette('search')}>
        <Search className="size-5" />
      </Button>
      <Button variant="ghost" size="icon" aria-label="Nowa wiadomość" onClick={() => openCommandPalette('new-message')}>
        <SquarePen className="size-5" />
      </Button>
    </header>
  );
}

function BottomNavLink({ item }: { item: NavItem }) {
  const active = useActive(item.to);
  const Icon = item.icon;
  return (
    <Link to={item.to} className={cn('relative flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 py-1.5 text-xs', active ? 'font-medium text-accent-hover' : 'text-muted')}>
      <Icon className="size-5" />
      <span className="max-w-full truncate">{item.shortLabel ?? item.label}</span>
      {item.useBadge && (
        <span className="absolute top-0.5 right-1/4">
          <Badge item={item} />
        </span>
      )}
    </Link>
  );
}

/** how many module items fit next to "Więcej" at 360–430 px */
export const BOTTOM_NAV_PRIMARY = 4;

export function splitBottomNav(items: NavItem[], primary = BOTTOM_NAV_PRIMARY): { primary: NavItem[]; more: NavItem[] } {
  if (items.length <= primary + 1) return { primary: items, more: [] };
  return { primary: items.slice(0, primary), more: items.slice(primary) };
}

function MoreSheet({ items, onClose }: { items: NavItem[]; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Więcej">
      <button type="button" aria-label="Zamknij" className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-border bg-surface p-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] shadow-pop">
        <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-border" />
        <ul className="grid grid-cols-3 gap-1">
          {items.map((item) => (
            <li key={item.to}>
              <MoreLink item={item} onNavigate={onClose} />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function MoreLink({ item, onNavigate }: { item: NavItem; onNavigate: () => void }) {
  const active = useActive(item.to);
  const Icon = item.icon;
  return (
    <Link to={item.to} onClick={onNavigate} className={cn('relative flex flex-col items-center gap-1 rounded-xl px-2 py-3 text-xs', active ? 'bg-surface-2 font-medium text-accent-hover' : 'text-fg hover:bg-surface-2')}>
      <Icon className="size-5" />
      <span className="max-w-full truncate">{item.label}</span>
      {item.useBadge && (
        <span className="absolute top-1.5 right-1/4">
          <Badge item={item} />
        </span>
      )}
    </Link>
  );
}

/** Phone bottom navigation: the first items plus a "Więcej" sheet with the rest. */
export function BottomNav() {
  const [open, setOpen] = useState(false);
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const { primary, more } = splitBottomNav(allNavItems);
  const moreActive = more.some((i) => pathname === i.to || pathname.startsWith(`${i.to}/`));
  useEffect(() => setOpen(false), [pathname]);
  return (
    <>
      <nav className="flex shrink-0 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
        {primary.map((item) => (
          <BottomNavLink key={item.to} item={item} />
        ))}
        {more.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            className={cn('relative flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 py-1.5 text-xs', moreActive || open ? 'font-medium text-accent-hover' : 'text-muted')}
            onClick={() => setOpen((v) => !v)}
          >
            <Ellipsis className="size-5" />
            <span>Więcej</span>
          </button>
        )}
      </nav>
      {open && <MoreSheet items={more} onClose={() => setOpen(false)} />}
    </>
  );
}
