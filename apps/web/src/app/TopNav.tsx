import { Link, useRouterState } from '@tanstack/react-router';
import { Menu as MenuIcon, Settings } from 'lucide-react';
import type { NavItem } from '@/module-api';
import { Button, CountBadge, cn } from '@/ui';
import { navItems } from './modules';

const SETTINGS: NavItem = { to: '/settings', label: 'Ustawienia', icon: Settings, order: 1000 };
export const allNavItems: NavItem[] = [...navItems, SETTINGS];

function useActive(to: string): boolean {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return pathname === to || pathname.startsWith(`${to}/`);
}

function Badge({ item }: { item: NavItem }) {
  const count = item.useBadge?.() ?? 0;
  return <CountBadge count={count} className="h-4 min-w-4 px-1 text-[10px]" />;
}

function TopNavLink({ item }: { item: NavItem }) {
  const active = useActive(item.to);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      className={cn(
        'relative flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
        active ? 'bg-surface-2 text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg',
      )}
    >
      <Icon className={cn('size-4', active && 'text-accent')} />
      {item.label}
      {item.useBadge && <Badge item={item} />}
    </Link>
  );
}

/** Desktop/tablet top navigation (modules: Czat, Zadania, Workflow, Automatyzacje, Wiedza, Marketplace; core: Ustawienia). */
export function TopNav({ onOpenSidebar }: { onOpenSidebar: () => void }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border bg-surface px-2 safe-area-pad">
      <Button variant="ghost" size="icon" className="md:hidden" aria-label="Menu" onClick={onOpenSidebar}>
        <MenuIcon className="size-5" />
      </Button>
      <nav className="hidden min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scrollbar-thin md:flex">
        {allNavItems.map((item) => (
          <TopNavLink key={item.to} item={item} />
        ))}
      </nav>
      <div className="flex-1 md:hidden" />
    </header>
  );
}

function BottomNavLink({ item }: { item: NavItem }) {
  const active = useActive(item.to);
  const Icon = item.icon;
  return (
    <Link to={item.to} className={cn('relative flex min-w-16 flex-1 flex-col items-center gap-0.5 px-1 py-1.5 text-[11px]', active ? 'text-accent' : 'text-muted')}>
      <Icon className="size-5" />
      <span className="max-w-full truncate">{item.label}</span>
      {item.useBadge && (
        <span className="absolute top-0.5 right-1/4">
          <Badge item={item} />
        </span>
      )}
    </Link>
  );
}

/** Phone bottom navigation. */
export function BottomNav() {
  return (
    <nav className="flex shrink-0 overflow-x-auto border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
      {allNavItems.map((item) => (
        <BottomNavLink key={item.to} item={item} />
      ))}
    </nav>
  );
}
