import type { KeyboardEvent } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { ChevronRight, Ellipsis, Search } from 'lucide-react';
import type { NavItem, SidebarSection } from '@/module-api';
import { openCommandPalette } from '@/lib/commands';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { cn, Collapse, CountBadge, Kbd, SelectionMark } from '@/ui';
import { shellMessages } from '../messages';
import { useSidebarFilter } from '../sidebar-filter';
import { SidebarFilters } from '../SidebarFilters';
import { SIDEBAR_ROW, MenuViews } from './menu-views';
import { mainNavItems, menuGroups, sectionBlocks, useNavItems, useNoViews } from './nav';
import { usePanelGroups } from './panel-groups';

const IS_MAC = detectMac();
const NONE_OPEN: readonly string[] = [];
const MORE_GROUP = 'main.more';
const MORE_LIST_ID = 'menu-more';
const MAX_SHOWN_COUNT = 99;

export function menuLabel(item: Pick<NavItem, 'label' | 'menuLabel' | 'badgeLabel'>, count: number): string {
  const label = item.menuLabel ?? item.label;
  if (count <= 0) return label;
  return item.badgeLabel ? `${label}: ${item.badgeLabel(count)}` : `${label} (${count})`;
}

function RowCount({ item, count }: { item: NavItem; count: number }) {
  if (count <= 0) return null;
  if (item.badgeTone !== 'waiting') return <CountBadge count={count} tone="quiet" />;
  return (
    <span aria-hidden data-menu-count className="shrink-0 rounded-xs bg-waiting px-1.5 py-px text-xs font-medium text-on-waiting tabular-nums">
      {count > MAX_SHOWN_COUNT ? `${MAX_SHOWN_COUNT}+` : count}
    </span>
  );
}

function RowLink({ item, active, count }: { item: NavItem; active: boolean; count: number }) {
  const Icon = item.icon;
  const Action = item.panelAction;
  return (
    <div className="group/row relative">
      <Link
        to={item.to}
        aria-label={menuLabel(item, count)}
        aria-current={active ? 'page' : undefined}
        data-nav-item
        className={cn(SIDEBAR_ROW, active ? 'text-ink' : 'text-muted hover:bg-selected hover:text-ink')}
      >
        {active && <SelectionMark group="menu-active" />}
        <Icon className="size-4 shrink-0" strokeWidth={1.8} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{item.menuLabel ?? item.label}</span>
        <span className={cn('inline-flex', Action && 'group-focus-within/row:invisible group-hover/row:invisible pointer-coarse:visible')}>
          <RowCount item={item} count={count} />
        </span>
      </Link>
      {Action && (
        <span className="absolute top-1/2 right-1 flex -translate-y-1/2 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:hidden">
          <Action />
        </span>
      )}
    </div>
  );
}

function BadgedRow({ item, active, useBadge }: { item: NavItem; active: boolean; useBadge: () => number }) {
  return <RowLink item={item} active={active} count={useBadge()} />;
}

function MenuEntry({ item, active }: { item: NavItem; active: boolean }) {
  return item.useBadge ? <BadgedRow item={item} active={active} useBadge={item.useBadge} /> : <RowLink item={item} active={active} count={0} />;
}

function Blocks({ blocks }: { blocks: readonly SidebarSection[] }) {
  const [filter] = useSidebarFilter();
  return blocks.filter((b) => !b.filters || filter === 'all' || b.filters.includes(filter)).map(({ id, component: Block }) => <Block key={id} />);
}

function OpenSectionBlocks({ item }: { item: NavItem }) {
  const onDetail = useRouterState({ select: (s) => s.location.pathname !== item.to });
  const blocks = sectionBlocks(item.to).filter((b) => b.show !== 'always' && (b.show !== 'detail' || onDetail));
  if (!blocks.length) return null;
  return (
    <div data-open-section={item.to} className="space-y-3 py-2 empty:hidden">
      <Blocks blocks={blocks} />
    </div>
  );
}

function Entries({ items, active }: { items: readonly NavItem[]; active: NavItem | null }) {
  return items.map((item) => {
    const current = active?.to === item.to;
    return (
      <div key={item.to}>
        <MenuEntry item={item} active={current} />
        {current && <OpenSectionBlocks item={item} />}
      </div>
    );
  });
}

function MoreEntries({ items, active }: { items: readonly NavItem[]; active: NavItem | null }) {
  const { isOpen, toggle } = usePanelGroups(NONE_OPEN);
  if (!items.length) return null;
  const holdsActive = items.some((i) => i.to === active?.to);
  const open = holdsActive || isOpen(MORE_GROUP);
  return (
    <div>
      <button
        type="button"
        data-nav-item
        aria-expanded={open}
        aria-controls={MORE_LIST_ID}
        aria-disabled={holdsActive || undefined}
        onClick={() => !holdsActive && toggle(MORE_GROUP)}
        className={cn(SIDEBAR_ROW, 'text-muted hover:bg-selected hover:text-ink')}
      >
        <Ellipsis className="size-4 shrink-0" strokeWidth={1.8} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{shellMessages.t('nav.more')}</span>
        <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 text-subtle transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
      </button>
      <Collapse id={MORE_LIST_ID} open={open} className="space-y-px">
        <Entries items={items} active={active} />
      </Collapse>
    </div>
  );
}

function SectionViews({ item }: { item: NavItem }) {
  const views = (item.useViews ?? useNoViews)();
  return views.length > 0 ? <MenuViews views={views} /> : null;
}

function MenuSection({ item, active }: { item: NavItem; active: NavItem | null }) {
  const onSectionPage = useRouterState({ select: (s) => s.location.pathname === item.to });
  const current = active?.to === item.to;
  return (
    <section aria-label={item.label} data-menu-section={item.to} className="space-y-3">
      <div className={item.menuLabel ? 'space-y-px' : 'space-y-4'}>
        <Blocks blocks={sectionBlocks(item.to).filter((b) => b.show === 'always')} />
        {item.menuLabel ? <MenuEntry item={item} active={current && onSectionPage} /> : <SectionViews item={item} />}
      </div>
      {current && <OpenSectionBlocks item={item} />}
    </section>
  );
}

function SearchRow() {
  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        data-nav-item
        aria-label={shellMessages.t('sidebar.search')}
        onClick={() => openCommandPalette('search')}
        className={cn(SIDEBAR_ROW, 'min-w-0 flex-1 text-muted hover:bg-selected hover:text-ink')}
      >
        <Search className="size-4 shrink-0" strokeWidth={1.8} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{shellMessages.t('nav.search')}</span>
        <span className="pointer-coarse:hidden">
          <Kbd>{formatShortcut('mod+k', IS_MAC)}</Kbd>
        </span>
      </button>
      <SidebarFilters />
    </div>
  );
}

function onMenuKeyDown(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-nav-item]')).filter((el) => !el.closest('[inert]'));
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
}

export function MainMenu({ active }: { active: NavItem | null }) {
  const { rows, more, sections } = menuGroups(mainNavItems(useNavItems()));
  return (
    <nav aria-label={shellMessages.t('sidebar.sections')} onKeyDown={onMenuKeyDown} className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-2 pt-1 pb-3 scrollbar-thin">
      <div className="space-y-px">
        <SearchRow />
        <Entries items={rows} active={active} />
        <MoreEntries items={more} active={active} />
      </div>
      {sections.map((item) => (
        <MenuSection key={item.to} item={item} active={active} />
      ))}
    </nav>
  );
}
