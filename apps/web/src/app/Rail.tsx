import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Gauge, ListChecks, LogOut, Monitor, Moon, Settings, Sun, WifiOff } from 'lucide-react';
import type { NavItem } from '@/module-api';
import { logout } from '@/lib/auth';
import { usePresence, useWsStatus } from '@/lib/hooks';
import { coreKeys } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import { ws } from '@/lib/ws';
import { Avatar, cn, Menu } from '@/ui';
import { useSession } from './session';
import { useStatusDashboard } from './status-bar/data';
import { barLimits, worstLevel } from './status-bar/format';
import { railFooterNavItems, railNavItems } from './TopNav';

// ---- tooltip ---------------------------------------------------------------------------------------

/**
 * Label to the right of a rail control on hover / keyboard focus. Rendered in a portal (the rail
 * scrolls, so an absolutely placed tip would be clipped). The control keeps its own aria-label.
 */
function RailTip({ tip, children }: { tip: ReactNode; children: ReactElement }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setAt({ top: r.top + r.height / 2, left: r.right + 8 });
  };
  const hide = () => setAt(null);
  return (
    <span ref={ref} className="relative flex" onPointerEnter={show} onPointerLeave={hide} onFocus={show} onBlur={hide} onClick={hide}>
      {children}
      {at &&
        createPortal(
          <span
            role="presentation"
            style={{ top: at.top, left: at.left }}
            className="pointer-events-none fixed z-[60] max-w-72 -translate-y-1/2 animate-fade-in rounded-md border border-border bg-surface px-2 py-1 text-xs font-medium whitespace-pre-line text-fg shadow-pop"
          >
            {tip}
          </span>,
          document.body,
        )}
    </span>
  );
}

// ---- sections --------------------------------------------------------------------------------------

const TILE =
  'relative grid size-10 shrink-0 place-items-center rounded-lg transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none';
const TILE_IDLE = 'text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-fg';
const TILE_ACTIVE = 'bg-sidebar-active text-white';

function RailBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span aria-hidden className="absolute -top-0.5 -right-0.5 h-4 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-accent-fg tabular-nums ring-2 ring-sidebar">
      {count > 99 ? '99+' : count}
    </span>
  );
}

function RailLinkInner({ item, active, count }: { item: NavItem; active: boolean; count: number }) {
  const Icon = item.icon;
  const label = count > 0 ? `${item.label} (${count})` : item.label;
  return (
    <RailTip tip={label}>
      <Link to={item.to} aria-label={label} aria-current={active ? 'page' : undefined} data-rail-item className={cn(TILE, active ? TILE_ACTIVE : TILE_IDLE)}>
        <Icon className="size-5" strokeWidth={active ? 2.25 : 2} aria-hidden />
        <RailBadge count={count} />
      </Link>
    </RailTip>
  );
}

function BadgedRailLink({ item, active, useBadge }: { item: NavItem; active: boolean; useBadge: () => number }) {
  return <RailLinkInner item={item} active={active} count={useBadge()} />;
}

/** the badge hook is fixed per item, so calling it from a dedicated component keeps hook order stable */
function RailLink({ item, active }: { item: NavItem; active: boolean }) {
  return item.useBadge ? <BadgedRailLink item={item} active={active} useBadge={item.useBadge} /> : <RailLinkInner item={item} active={active} count={0} />;
}

// ---- user ------------------------------------------------------------------------------------------

function UserMenu() {
  const { user, org, settings, updateSettings } = useSession();
  const presence = usePresence(user.id);
  const [theme, setTheme] = useTheme();
  const qc = useQueryClient();
  const navigate = useNavigate();
  // PLQ-447: the rail's limit rings are gone (the status bar shows the same numbers); the menu keeps
  // them reachable when the status bar or its limits item is switched off
  const dash = useStatusDashboard(true);
  const limits = useMemo(() => barLimits(dash.data?.limits), [dash.data?.limits]);
  const critical = limits.length > 0 && worstLevel(limits.map((l) => l.level)) === 'critical';
  const limitsHint = limits.map((l) => `${l.short} ${l.left === null ? '?' : `${l.left}%`}`).join(' · ');
  return (
    <Menu
      items={[
        {
          // PLQ-467: the header is the way to my own profile (the page others see, with „Edytuj profil”)
          label: (
            <span className="block min-w-0">
              <span className="block max-w-56 truncate font-medium">{user.name}</span>
              <span className="block max-w-56 truncate text-xs text-muted">{user.email}</span>
            </span>
          ),
          icon: <Avatar name={user.name} src={user.avatarUrl} size="sm" />,
          hint: 'Mój profil',
          onSelect: () => void navigate({ to: '/people/$userId', params: { userId: user.id } } as never),
        },
        { type: 'separator' },
        { label: 'Ustawienia', icon: <Settings />, onSelect: () => void navigate({ to: '/settings' }) },
        {
          label: 'Limity Claude',
          icon: <Gauge />,
          ...(limitsHint ? { hint: <span className={cn('tabular-nums', critical && 'font-medium text-danger')}>{limitsHint}</span> } : {}),
          onSelect: () => void navigate({ to: '/settings', search: { tab: 'ai-accounts' } as never }),
        },
        {
          // U7: brings back the onboarding bar on Pulpit (hidden, finished or for an older account)
          label: 'Pierwsze kroki',
          icon: <ListChecks />,
          onSelect: () => {
            void updateSettings({ onboarding: { ...(settings.onboarding ?? {}), [org.id]: { resumed: true } } });
            void navigate({ to: '/dashboard' });
          },
        },
        { type: 'separator' },
        { label: 'Jasny motyw', icon: theme === 'light' ? <Check /> : <Sun />, onSelect: () => setTheme('light') },
        { label: 'Ciemny motyw', icon: theme === 'dark' ? <Check /> : <Moon />, onSelect: () => setTheme('dark') },
        { label: 'Systemowy', icon: theme === 'system' ? <Check /> : <Monitor />, onSelect: () => setTheme('system') },
        { type: 'separator' },
        {
          label: 'Wyloguj',
          icon: <LogOut />,
          danger: true,
          onSelect: () =>
            void logout().then(() => {
              ws.stop();
              qc.setQueryData(coreKeys.me, null);
              qc.clear();
            }),
        },
      ]}
      trigger={(p) => (
        <RailTip tip={user.name}>
          <button {...p} type="button" aria-label={`Konto: ${user.name}`} className={cn(TILE, TILE_IDLE)}>
            <Avatar name={user.name} src={user.avatarUrl} size="sm" status={presence === 'offline' ? 'online' : presence} />
          </button>
        </RailTip>
      )}
    />
  );
}

function ConnectionWarning() {
  const status = useWsStatus();
  if (status === 'open') return null;
  return (
    <RailTip tip="Brak połączenia — ponawiam…">
      <span role="status" aria-label="Brak połączenia — ponawiam…" className="grid size-10 place-items-center text-warning">
        <WifiOff className="size-4 animate-pulse motion-reduce:animate-none" aria-hidden />
      </span>
    </RailTip>
  );
}

// ---- rail ------------------------------------------------------------------------------------------

/** ↑/↓ (and Home/End) move between the rail controls; Tab works as usual */
function onRailKeyDown(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('a[data-rail-item], button'));
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
}

const RAIL_ITEMS = railNavItems();
const RAIL_FOOTER_ITEMS = railFooterNavItems();

/**
 * The icon rail at the far left (desktop / tablet): the app's sections, then the footer sections
 * (Marketplace) and the user menu at the bottom. Ustawienia and Claude limits live in the user menu
 * (limits also in the status bar), not as rail tiles (PLQ-447). The section sidebar next to it
 * follows the active item.
 */
export function Rail({ active }: { active: NavItem | null }) {
  const stack = useRef<HTMLElement>(null);
  // keep the active item in view when the window is short enough for the stack to scroll
  useLayoutEffect(() => {
    stack.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.to]);
  return (
    <div className="flex w-14 shrink-0 flex-col items-center" onKeyDown={onRailKeyDown}>
      <nav ref={stack} aria-label="Sekcje" className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto py-2 [scrollbar-width:none]">
        {RAIL_ITEMS.map((item) => (
          <RailLink key={item.to} item={item} active={active?.to === item.to} />
        ))}
      </nav>
      <div className="flex w-full flex-col items-center gap-1 border-t border-white/10 pt-2 pb-2">
        <ConnectionWarning />
        {RAIL_FOOTER_ITEMS.map((item) => (
          <RailLink key={item.to} item={item} active={active?.to === item.to} />
        ))}
        <UserMenu />
      </div>
    </div>
  );
}
