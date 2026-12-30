import type { KeyboardEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { WifiOff } from 'lucide-react';
import type { NavItem } from '@/module-api';
import { useWsStatus } from '@/lib/hooks';
import { cn, SelectionMark } from '@/ui';
import { NavTip } from '../NavTip';
import { UserMenu } from '../UserMenu';
import { shellMessages } from '../messages';
import { footerNavItems, mainNavItems, useNavItems } from './nav';

export function railLabel(item: Pick<NavItem, 'label' | 'badgeLabel'>, count: number): string {
  if (count <= 0) return item.label;
  return item.badgeLabel ? `${item.label}: ${item.badgeLabel(count)}` : `${item.label} (${count})`;
}

const MAX_SHOWN_COUNT = 99;

function RailLink({ item, active, count }: { item: NavItem; active: boolean; count: number }) {
  const Icon = item.icon;
  const label = railLabel(item, count);
  return (
    <NavTip tip={count > 0 ? label : null} className="w-full">
      <Link
        to={item.to}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        data-nav-item
        className={cn(
          'relative isolate flex w-full shrink-0 flex-col items-center gap-0.5 rounded-lg px-0.5 py-1.5 text-2xs font-medium transition-colors duration-(--motion-exit) focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none',
          active ? 'text-ink' : 'text-muted hover:bg-selected hover:text-ink',
        )}
      >
        {active && <SelectionMark group="rail-active" />}
        <Icon className="size-5" strokeWidth={1.7} aria-hidden />
        <span className="max-w-full truncate">{item.label}</span>
        {count > 0 && (
          <span aria-hidden data-rail-count className="absolute top-0.5 left-1/2 ml-1 min-w-4 rounded-full bg-honey px-1 text-center text-2xs leading-4 font-semibold text-on-honey tabular-nums">
            {count > MAX_SHOWN_COUNT ? `${MAX_SHOWN_COUNT}+` : count}
          </span>
        )}
      </Link>
    </NavTip>
  );
}

function BadgedRailLink({ item, active, useBadge }: { item: NavItem; active: boolean; useBadge: () => number }) {
  return <RailLink item={item} active={active} count={useBadge()} />;
}

function RailEntry({ item, active }: { item: NavItem; active: boolean }) {
  return item.useBadge ? <BadgedRailLink item={item} active={active} useBadge={item.useBadge} /> : <RailLink item={item} active={active} count={0} />;
}

function ConnectionWarning() {
  const status = useWsStatus();
  if (status === 'open') return null;
  const label = shellMessages.t('sidebar.reconnecting');
  return (
    <NavTip tip={label}>
      <span role="status" aria-label={label} className="grid size-9 place-items-center text-danger">
        <WifiOff className="size-4 animate-pulse motion-reduce:animate-none" aria-hidden />
      </span>
    </NavTip>
  );
}

function onNavKeyDown(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-nav-item]'));
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
}

export function Rail({ active }: { active: NavItem | null }) {
  const items = useNavItems();
  const entry = (item: NavItem) => <RailEntry key={item.to} item={item} active={active?.to === item.to} />;
  return (
    <nav aria-label={shellMessages.t('sidebar.sections')} onKeyDown={onNavKeyDown} className="rail-divider flex h-full w-rail shrink-0 flex-col items-center border-r border-line bg-bg py-3">
      <div className="titlebar-inset w-full" data-tauri-drag-region />
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-x-hidden px-1 overflow-y-auto [scrollbar-width:none]">
        {mainNavItems(items).map(entry)}
        <div className="mt-auto flex w-full flex-col items-center gap-0.5 pt-3">{footerNavItems(items).map(entry)}</div>
      </div>
      <div className="mt-1.5 flex flex-col items-center gap-1">
        <ConnectionWarning />
        <UserMenu />
      </div>
    </nav>
  );
}
