import { useEffect, useMemo, useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { ChevronRight, Ellipsis, LifeBuoy, Menu as MenuIcon, Search, Settings, SquarePen } from 'lucide-react';
import type { NavItem } from '@/module-api';
import { openCommandPalette } from '@/lib/commands';
import { useSoftKeyboardOpen } from '@/lib/soft-keyboard';
import { Avatar, Button, CountBadge, cn, usePresence } from '@/ui';
import { useModulesOff, enabledOnly } from '@/lib/org-modules';
import { moduleOf, navItems, sectionRoutes } from './modules';
import { useSession } from './session';
import { shellMessages } from './messages';

/** desktop: at the bottom of the sidebar below Marketplace and Support, above the user menu; phones: the bottom bar's "More" */
export const SETTINGS_NAV_ITEM: NavItem = {
  to: '/settings',
  get label() {
    return shellMessages.t('nav.settings');
  },
  icon: Settings,
  order: 1020,
  placement: 'footer',
};

/** PLQ-466: at the bottom of the sidebar right below Marketplace (above Settings); phones: "More" */
export const SUPPORT_NAV_ITEM: NavItem = {
  to: '/support',
  get label() {
    return shellMessages.t('nav.support');
  },
  icon: LifeBuoy,
  order: 1010,
  placement: 'footer',
};

/** core routes without a nav item of their own: a person's profile opens next to the conversations */
const CORE_SECTION_ROUTES: { path: string; nav: string }[] = [{ path: '/people', nav: '/chat' }];

/** Adds `sectionRoutes` (`{ path, nav }`) to the `match` prefixes of the section they belong to. */
export function withSectionRoutes(items: readonly NavItem[], routes: readonly { path: string; nav: string }[]): NavItem[] {
  return items.map((item) => {
    const extra = routes.filter((r) => r.nav === item.to).map((r) => r.path);
    return extra.length ? { ...item, match: [...(item.match ?? []), ...extra] } : item;
  });
}

export const allNavItems: NavItem[] = withSectionRoutes([...navItems, SETTINGS_NAV_ITEM, SUPPORT_NAV_ITEM], [...sectionRoutes, ...CORE_SECTION_ROUTES]);

/** PLQ-639 (D86): `allNavItems` without the sections of modules switched off in the current org */
export function useNavItems(): NavItem[] {
  const off = useModulesOff();
  return useMemo(() => {
    if (!off.size) return allNavItems;
    const on = <T extends object>(items: readonly T[]) => enabledOnly(items, off, (i) => moduleOf(i));
    return withSectionRoutes([...on(navItems), SETTINGS_NAV_ITEM, SUPPORT_NAV_ITEM], [...on(sectionRoutes), ...CORE_SECTION_ROUTES]);
  }, [off]);
}

/** the desktop sidebar's main sections (`placement: 'footer'` items sit at its bottom) */
export function mainNavItems(items: NavItem[] = allNavItems): NavItem[] {
  return items.filter((item) => item.placement === undefined);
}

/** items at the bottom of the desktop sidebar, right above the user menu, by `order` (Marketplace, Support, then Settings) */
export function footerNavItems(items: NavItem[] = allNavItems): NavItem[] {
  return items.filter((item) => item.placement === 'footer').sort((a, b) => a.order - b.order);
}

function useActive(to: string): boolean {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return pathname === to || pathname.startsWith(`${to}/`);
}

function Badge({ item }: { item: NavItem }) {
  const count = item.useBadge?.() ?? 0;
  return <CountBadge count={count} className="h-[18px] min-w-[18px] px-1" />;
}

/** Phone-only header with the drawer button (desktop: the sidebar and the top bar). */
export function TopNav({ onOpenSidebar }: { onOpenSidebar: () => void }) {
  return (
    <header className="titlebar-pad flex h-12 shrink-0 items-center gap-1 bg-sidebar px-2 text-sidebar-fg safe-area-pad md:hidden">
      <Button variant="ghost" size="icon" aria-label={shellMessages.t('nav.menu')} onClick={onOpenSidebar}>
        <MenuIcon className="size-5" />
      </Button>
      <div className="flex-1" />
      <Button variant="ghost" size="icon" aria-label={shellMessages.t('nav.search')} onClick={() => openCommandPalette('search')}>
        <Search className="size-5" />
      </Button>
      <Button variant="ghost" size="icon" aria-label={shellMessages.t('nav.newMessage')} onClick={() => openCommandPalette('new-message')}>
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

/** how many module items fit next to "More" at 360–430 px */
export const BOTTOM_NAV_PRIMARY = 4;

export function splitBottomNav(items: NavItem[], primary = BOTTOM_NAV_PRIMARY): { primary: NavItem[]; more: NavItem[] } {
  if (items.length <= primary + 1) return { primary: items, more: [] };
  return { primary: items.slice(0, primary), more: items.slice(primary) };
}

function MoreSheet({ items, open, onClose }: { items: NavItem[]; open: boolean; onClose: () => void }) {
  const presence = usePresence(open);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!presence.mounted) return null;
  return (
    <div ref={presence.ref} inert={!open} className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label={shellMessages.t('nav.more')}>
      <button type="button" data-state={presence.state} aria-label={shellMessages.t('close')} className="absolute inset-0 motion-fade bg-black/40" onClick={onClose} />
      <div
        data-state={presence.state}
        className="absolute inset-x-0 bottom-0 motion-sheet rounded-t-2xl border-t border-border bg-surface p-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] shadow-pop"
      >
        <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-border" />
        <ProfileLink onNavigate={onClose} />
        <div className="mx-3 mb-1 h-px bg-border" />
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

/** PLQ-467: the phone's way to my own profile (desktop: the user menu's header row) */
function ProfileLink({ onNavigate }: { onNavigate: () => void }) {
  const { user } = useSession();
  const active = useActive(`/people/${user.id}`);
  return (
    <Link
      to="/people/$userId"
      params={{ userId: user.id }}
      onClick={onNavigate}
      aria-label={shellMessages.t('nav.myProfileOf', { name: user.name })}
      className={cn('mb-1 flex min-h-control-lg items-center gap-3 rounded-xl px-3 py-2', active ? 'bg-surface-2' : 'hover:bg-surface-2')}
    >
      <Avatar name={user.name} src={user.avatarUrl} size="md" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-fg">{user.name}</span>
        <span className="block truncate text-xs text-muted">{user.email}</span>
      </span>
      <span className="text-xs text-subtle">{shellMessages.t('nav.myProfile')}</span>
      <ChevronRight className="size-4 shrink-0 text-subtle" aria-hidden />
    </Link>
  );
}

function MoreLink({ item, onNavigate }: { item: NavItem; onNavigate: () => void }) {
  const active = useActive(item.to);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      onClick={onNavigate}
      className={cn('relative flex flex-col items-center gap-1 rounded-xl px-2 py-3 text-xs', active ? 'bg-surface-2 font-medium text-accent-hover' : 'text-fg hover:bg-surface-2')}
    >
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

/**
 * Phone bottom navigation: the first items plus a "More" sheet with the rest. While the on-screen
 * keyboard is up (typing in the composer, a search) it is gone, so the keyboard does not leave a
 * sliver of screen for the content; it comes back on blur. No transition: the keyboard animates already.
 */
export function BottomNav() {
  const [open, setOpen] = useState(false);
  const keyboard = useSoftKeyboardOpen();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const { user } = useSession();
  const { primary, more } = splitBottomNav(useNavItems());
  const moreActive = pathname === `/people/${user.id}` || more.some((i) => pathname === i.to || pathname.startsWith(`${i.to}/`));
  useEffect(() => setOpen(false), [pathname]);
  return (
    <>
      <nav data-bottom-nav className={cn('flex shrink-0 bg-sidebar pb-[env(safe-area-inset-bottom)] md:hidden', keyboard && 'hidden')}>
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
            <span>{shellMessages.t('nav.more')}</span>
          </button>
        )}
      </nav>
      <MoreSheet items={more} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
