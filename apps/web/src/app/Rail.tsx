import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ListChecks, LogOut, Monitor, Moon, Settings, Sun, WifiOff } from 'lucide-react';
import type { NavItem } from '@/module-api';
import { logout } from '@/lib/auth';
import { usePresence, useWsStatus } from '@/lib/hooks';
import { coreKeys } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import { ws } from '@/lib/ws';
import { Avatar, cn, Menu, type LimitLevel } from '@/ui';
import { useSession } from './session';
import { useNavigateTo } from './CommandPalette';
import { useStatusDashboard } from './status-bar/data';
import { barLimits, worstLevel, type BarLimit } from './status-bar/format';
import { railFooterNavItems, railNavItems, SETTINGS_NAV_ITEM } from './TopNav';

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

// ---- Claude limits ---------------------------------------------------------------------------------

/** same palette as the limit meters (ui/LimitMeter) */
const RING_STROKE: Record<LimitLevel, string> = { plenty: 'stroke-status-done', low: 'stroke-status-blocked', critical: 'stroke-danger', unknown: 'stroke-transparent' };

function Ring({ limit, r }: { limit: BarLimit; r: number }) {
  const c = 2 * Math.PI * r;
  const left = limit.left ?? 0;
  return (
    <>
      <circle cx="16" cy="16" r={r} fill="none" strokeWidth="3" className="stroke-white/10" />
      <circle
        cx="16"
        cy="16"
        r={r}
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray={`${(c * left) / 100} ${c}`}
        className={cn(RING_STROKE[limit.level], 'transition-[stroke-dasharray] duration-500 ease-out motion-reduce:transition-none')}
      />
    </>
  );
}

/** Remaining Claude limits as concentric rings (outer: 5 h window, inner: the week). Click → Konta AI. */
function LimitRings() {
  const dash = useStatusDashboard(true);
  const limits = useMemo(() => barLimits(dash.data?.limits), [dash.data?.limits]);
  const navigateTo = useNavigateTo();
  if (limits.length === 0) return null;
  const level = worstLevel(limits.map((l) => l.level));
  const sentence = limits.map((l) => l.description).join('\n');
  return (
    <RailTip tip={`Limity Claude\n${sentence}\nKliknij, aby otworzyć Konta AI.`}>
      <button
        type="button"
        aria-label={`Limity Claude. ${limits.map((l) => l.description).join('. ')}`}
        data-limit-level={level}
        onClick={() => navigateTo('/settings?tab=ai-accounts')}
        className={cn(TILE, TILE_IDLE, level === 'critical' && 'bg-danger/15')}
      >
        <svg viewBox="0 0 32 32" className="size-8 -rotate-90" aria-hidden>
          {limits[0] && <Ring limit={limits[0]} r={13} />}
          {limits[1] && <Ring limit={limits[1]} r={8} />}
        </svg>
      </button>
    </RailTip>
  );
}

// ---- user ------------------------------------------------------------------------------------------

function UserMenu() {
  const { user, org, settings, updateSettings } = useSession();
  const presence = usePresence(user.id);
  const [theme, setTheme] = useTheme();
  const qc = useQueryClient();
  const navigate = useNavigate();
  return (
    <Menu
      items={[
        { type: 'label', label: `${user.name} · ${user.email}` },
        { label: 'Ustawienia', icon: <Settings />, onSelect: () => void navigate({ to: '/settings' }) },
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
 * The icon rail at the far left (desktop / tablet): the app's sections, then Claude limits,
 * Ustawienia, the footer sections (Marketplace) and the user menu at the bottom. The section sidebar next to it follows the active item.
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
        <LimitRings />
        <RailLink item={SETTINGS_NAV_ITEM} active={active?.to === SETTINGS_NAV_ITEM.to} />
        {RAIL_FOOTER_ITEMS.map((item) => (
          <RailLink key={item.to} item={item} active={active?.to === item.to} />
        ))}
        <UserMenu />
      </div>
    </div>
  );
}
