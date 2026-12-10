import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { Archive, Check, ChevronsUpDown, FolderKanban, Plus, Search, WifiOff } from 'lucide-react';
import type { Project } from '@hive/contracts';
import type { NavItem, SidebarSection } from '@/module-api';
import { openCommandPalette } from '@/lib/commands';
import { useWsStatus } from '@/lib/hooks';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { afterMotion, CountBadge, cn, Menu } from '@/ui';
export { SidebarHeading, SidebarItem, SidebarAddButton, SidebarMore, collapseList, useSidebarExpanded } from './sidebar-parts';
export { CreateProjectDialog } from './CreateProjectDialog';
import { CreateProjectDialog } from './CreateProjectDialog';
import { isModuleOn } from '@/lib/org-modules';
import { ArchiveProjectDialog } from './ProjectLifecycle';
import { moduleOf, sidebarSections } from './modules';
import { useSession } from './session';
import { Logo } from './Logo';
import { useSidebarFilter } from './sidebar-filter';
import { SIDEBAR_PANEL_ID, SidebarFilters, sidebarTabId } from './SidebarFilters';
import { footerNavItems, mainNavItems, useNavItems } from './TopNav';
import { NavTip } from './NavTip';
import { UserMenu } from './UserMenu';
import { orgMenuItems } from './org-menu';
import { shellMessages } from './messages';

export function sectionBlocks(nav: string | null | undefined, sections: readonly SidebarSection[] = sidebarSections): SidebarSection[] {
  return nav ? sections.filter((s) => s.nav === nav && isModuleOn(moduleOf(s) ?? '')) : [];
}

export const SECTION_SIDEBAR_ID = 'section-sidebar';

export function OrgProjectSwitcher({ variant }: { variant: 'bar' | 'panel' }) {
  const { org, orgs, projects, project, setOrg, setProject, hasRole } = useSession();
  const [creating, setCreating] = useState(false);
  const [archiving, setArchiving] = useState<Project | null>(null);
  const bar = variant === 'bar';
  return (
    <div className={bar ? 'flex min-w-0 items-center gap-0.5' : 'space-y-1 px-2 pt-3'}>
      {orgs.length > 1 ? (
        <Menu
          items={orgMenuItems(orgs, org, setOrg)}
          trigger={(p) => (
            <button
              {...p}
              type="button"
              aria-label={shellMessages.t('sidebar.org', { name: org.name })}
              className={cn(
                'flex min-w-0 items-center text-left hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                bar ? 'h-7 gap-1.5 rounded-md px-1.5' : 'w-full gap-2.5 rounded-lg px-2 py-1.5',
              )}
            >
              <OrgName name={org.name} bar={bar} />
              <ChevronsUpDown className={cn('shrink-0 text-sidebar-muted', bar ? 'size-3.5' : 'size-4')} aria-hidden />
            </button>
          )}
        />
      ) : (
        <div data-testid="org-name" title={shellMessages.t('sidebar.org', { name: org.name })} className={cn('flex min-w-0 items-center', bar ? 'h-7 gap-1.5 px-1.5' : 'w-full gap-2.5 px-2 py-1.5')}>
          <OrgName name={org.name} bar={bar} />
        </div>
      )}
      {bar && (
        <span aria-hidden className="px-0.5 text-sm text-sidebar-ink/20">
          /
        </span>
      )}
      <Menu
        items={[
          { label: shellMessages.t('sidebar.allProjects'), icon: project === null ? <Check /> : <FolderKanban />, onSelect: () => setProject(null) },
          ...(projects.length ? [{ type: 'separator' as const }] : []),
          ...projects.map((p) => ({ label: p.name, icon: p.id === project?.id ? <Check /> : <FolderKanban />, onSelect: () => setProject(p.id) })),
          { type: 'separator' as const },
          { label: shellMessages.t('sidebar.newProject'), icon: <Plus />, onSelect: () => setCreating(true) },
          ...(project && hasRole('admin') ? [{ label: shellMessages.t('sidebar.archiveProject', { name: project.name }), icon: <Archive />, onSelect: () => setArchiving(project) }] : []),
        ]}
        trigger={(p) => (
          <button
            {...p}
            type="button"
            aria-label={shellMessages.t('sidebar.project', { name: project?.name ?? shellMessages.t('sidebar.allProjects') })}
            className={cn(
              'flex min-w-0 items-center gap-2 text-left text-sm text-sidebar-fg hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              bar ? 'h-7 rounded-md px-1.5' : 'w-full rounded-lg px-2 py-1',
            )}
          >
            <FolderKanban className="size-4 shrink-0 text-sidebar-muted" aria-hidden />
            <span className={cn('min-w-0 truncate', bar ? 'max-w-48' : 'flex-1')}>{project?.name ?? shellMessages.t('sidebar.allProjects')}</span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-sidebar-muted" aria-hidden />
          </button>
        )}
      />
      <CreateProjectDialog open={creating} onClose={() => setCreating(false)} />
      <ArchiveProjectDialog project={archiving} onClose={() => setArchiving(null)} />
    </div>
  );
}

function OrgName({ name, bar }: { name: string; bar: boolean }) {
  return (
    <>
      <Logo className={bar ? 'size-5 shrink-0' : 'size-7 shrink-0'} />
      <span className={cn('min-w-0 truncate font-display font-extrabold tracking-[-0.01em] text-sidebar-ink', bar ? 'max-w-40 text-sm' : 'flex-1 text-base')}>{name}</span>
    </>
  );
}

const IS_MAC = detectMac();

export function SearchButton({ variant }: { variant: 'bar' | 'panel' }) {
  const bar = variant === 'bar';
  return (
    <div className={bar ? 'shrink-0' : 'px-2 pt-2'}>
      <button
        type="button"
        aria-label={shellMessages.t('sidebar.search')}
        onClick={() => openCommandPalette('search')}
        className={cn(
          'flex items-center gap-2 rounded-lg bg-sidebar-ink/5 text-left text-sm text-sidebar-muted transition-colors hover:bg-hover hover:text-sidebar-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          bar ? 'h-7 px-2 lg:w-56' : 'w-full px-2 py-1.5',
        )}
      >
        <Search className="size-4 shrink-0" aria-hidden />
        <span className={cn('min-w-0 flex-1 truncate', bar && 'hidden lg:inline')}>{shellMessages.t('sidebar.searchEllipsis')}</span>
        <kbd className={cn('font-sans text-[11px] text-sidebar-muted', bar ? 'hidden lg:inline' : 'hidden md:inline')}>{formatShortcut('mod+k', IS_MAC)}</kbd>
      </button>
    </div>
  );
}

function useMoreBelow<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, []);
  return [ref, more] as const;
}

const fadeWhenMoreBelow = (more: boolean) => more && '[mask-image:linear-gradient(to_bottom,#000_calc(100%-3rem),transparent)]';

function SectionBlocks({ blocks }: { blocks: SidebarSection[] }) {
  const [filter] = useSidebarFilter();
  const filtered = blocks.some((b) => b.filters);
  const shown = filtered ? blocks.filter((b) => filter === 'all' || b.filters?.includes(filter)) : blocks;
  const list = shown.map(({ id, component: Block }) => <Block key={id} />);
  if (!filtered) return <div className="space-y-4">{list}</div>;
  return (
    <>
      <SidebarFilters />
      <div id={SIDEBAR_PANEL_ID} role="tabpanel" aria-labelledby={sidebarTabId(filter)} className="mt-2 space-y-4">
        {list}
      </div>
    </>
  );
}

const ROW = 'flex items-center rounded-lg text-sm transition-colors duration-(--motion-exit) focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none';

interface SectionRowProps {
  item: NavItem;
  active: boolean;
  open: boolean;
  collapsed: boolean;
}

function SectionRow({ item, active, open, collapsed, count }: SectionRowProps & { count: number }) {
  const Icon = item.icon;
  const label = count > 0 ? `${item.label} (${count})` : item.label;
  return (
    <NavTip tip={collapsed ? label : null}>
      <Link
        to={item.to}
        aria-label={collapsed ? label : undefined}
        aria-current={active ? 'page' : undefined}
        data-nav-item
        className={cn(
          ROW,
          collapsed ? 'relative size-control-lg shrink-0 justify-center' : 'h-control-md w-full gap-2 px-2',
          active ? (open ? 'font-medium text-sidebar-ink hover:bg-hover' : 'bg-selected font-medium text-sidebar-ink') : 'text-sidebar-fg hover:bg-hover hover:text-sidebar-ink',
        )}
      >
        <Icon className={cn('size-4 shrink-0', active ? 'text-accent-hover' : 'text-sidebar-muted')} aria-hidden />
        {collapsed ? (
          count > 0 && (
            <span
              aria-hidden
              className="absolute -top-1 -right-1 h-3.5 min-w-3.5 rounded-full bg-accent-soft px-0.5 text-center text-2xs leading-3.5 font-semibold text-accent-hover tabular-nums ring-2 ring-sidebar"
            >
              {count > 99 ? '99+' : count}
            </span>
          )
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            <CountBadge count={count} tone="quiet" />
          </>
        )}
      </Link>
    </NavTip>
  );
}

function BadgedSectionRow({ useBadge, ...props }: SectionRowProps & { useBadge: () => number }) {
  return <SectionRow {...props} count={useBadge()} />;
}

function SectionEntry({ item, active, collapsed }: { item: NavItem; active: boolean; collapsed: boolean }) {
  const blocks = active && !collapsed ? sectionBlocks(item.to) : [];
  const open = blocks.length > 0;
  const row = item.useBadge ? (
    <BadgedSectionRow item={item} active={active} open={open} collapsed={collapsed} useBadge={item.useBadge} />
  ) : (
    <SectionRow item={item} active={active} open={open} collapsed={collapsed} count={0} />
  );
  if (!open) return row;
  return (
    <div>
      {row}
      <div role="group" aria-label={item.label} className="mt-1 mb-3 ml-4 border-l border-sidebar-ink/10 pl-1.5">
        <SectionBlocks blocks={blocks} />
      </div>
    </div>
  );
}

function ConnectionWarning({ collapsed }: { collapsed: boolean }) {
  const status = useWsStatus();
  if (status === 'open') return null;
  const label = shellMessages.t('sidebar.reconnecting');
  return (
    <NavTip tip={collapsed ? label : null}>
      <span role="status" aria-label={label} className={cn('flex items-center text-sm text-warning', collapsed ? 'size-control-lg justify-center' : 'h-control-md w-full gap-2 px-2')}>
        <WifiOff className="size-4 shrink-0 animate-pulse motion-reduce:animate-none" aria-hidden />
        {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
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

export function Sidebar({ active, collapsed }: { active: NavItem | null; collapsed: boolean }) {
  const [listRef, moreBelow] = useMoreBelow<HTMLElement>();
  const rootRef = useRef<HTMLDivElement>(null);
  const [iconsOnly, setIconsOnly] = useState(collapsed);
  if (!collapsed && iconsOnly) setIconsOnly(false);
  useLayoutEffect(() => {
    if (!collapsed || iconsOnly) return;
    return afterMotion(rootRef.current, () => setIconsOnly(true), false);
  }, [collapsed, iconsOnly]);
  useLayoutEffect(() => {
    listRef.current?.querySelector('[data-nav-item][aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.to, listRef]);
  const navItems = useNavItems();
  const entry = (item: NavItem) => <SectionEntry key={item.to} item={item} active={active?.to === item.to} collapsed={iconsOnly} />;
  const fixedWidth = !iconsOnly && 'w-65 shrink-0';
  return (
    <div
      ref={rootRef}
      id={SECTION_SIDEBAR_ID}
      data-collapsed={collapsed || undefined}
      onKeyDown={onNavKeyDown}
      className={cn(
        'flex h-full shrink-0 flex-col overflow-hidden text-sidebar-fg transition-[width] duration-(--motion-layout) ease-layout motion-reduce:transition-none',
        collapsed ? 'w-14' : 'w-65',
      )}
    >
      <nav
        ref={listRef}
        aria-label={shellMessages.t('sidebar.sections')}
        data-more-below={moreBelow || undefined}
        className={cn('min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-2', fixedWidth, iconsOnly ? '[scrollbar-width:none]' : 'scrollbar-thin', fadeWhenMoreBelow(moreBelow))}
      >
        <div className={cn('flex min-h-full flex-col', iconsOnly ? 'items-center gap-1' : 'gap-0.5')}>
          {mainNavItems(navItems).map(entry)}
          <div className={cn('mt-auto flex w-full flex-col pt-4', iconsOnly ? 'items-center gap-1' : 'gap-0.5')}>{footerNavItems(navItems).map(entry)}</div>
        </div>
      </nav>
      <div className={cn('flex shrink-0 flex-col gap-1 border-t border-sidebar-ink/8 p-2', fixedWidth, iconsOnly && 'items-center')}>
        <ConnectionWarning collapsed={iconsOnly} />
        <UserMenu collapsed={iconsOnly} />
      </div>
    </div>
  );
}

export function DrawerSidebar({ item, chat, state, className }: { item: NavItem | null; chat: NavItem | null; state?: 'open' | 'closed'; className?: string }) {
  const [listRef, moreBelow] = useMoreBelow<HTMLElement>();
  const own = sectionBlocks(item?.to);
  const [shownItem, blocks] = item && own.length ? [item, own] : chat ? [chat, sectionBlocks(chat.to)] : [null, []];
  return (
    <aside aria-label={shellMessages.t('sidebar.panel')} data-state={state} className={cn('flex h-full w-64 flex-col bg-sidebar text-sidebar-fg', className)}>
      <div className="titlebar-inset" data-tauri-drag-region />
      <OrgProjectSwitcher variant="panel" />
      <SearchButton variant="panel" />
      {shownItem && blocks.length > 0 && (
        <>
          <h2 className="truncate px-4 pt-3 pb-1 font-display text-[15px] font-extrabold tracking-[-0.01em] text-sidebar-ink">{shownItem.label}</h2>
          <nav
            ref={listRef}
            aria-label={shownItem.label}
            data-more-below={moreBelow || undefined}
            className={cn('min-h-0 flex-1 overflow-y-auto px-2 pb-3 scrollbar-thin', fadeWhenMoreBelow(moreBelow))}
          >
            <SectionBlocks key={shownItem.to} blocks={blocks} />
          </nav>
        </>
      )}
    </aside>
  );
}
