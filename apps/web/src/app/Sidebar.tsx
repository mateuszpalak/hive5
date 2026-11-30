import { useEffect, useRef, useState } from 'react';
import { Building2, Check, ChevronsUpDown, FolderKanban, Plus, Search } from 'lucide-react';
import type { NavItem, SidebarSection } from '@/module-api';
import { openCommandPalette } from '@/lib/commands';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { cn, Menu } from '@/ui';
export { SidebarHeading, SidebarItem, SidebarAddButton, SidebarMore, collapseList, useSidebarExpanded } from './sidebar-parts';
export { CreateProjectDialog } from './CreateProjectDialog';
import { CreateProjectDialog } from './CreateProjectDialog';
import { sidebarSections } from './modules';
import { CORE_SIDEBAR_SECTIONS } from './core-sections';
import { useSession } from './session';
import { Logo } from './Logo';
import { useSidebarFilter } from './sidebar-filter';
import { SIDEBAR_PANEL_ID, SidebarFilters, sidebarTabId } from './SidebarFilters';
import { shellMessages } from './messages';

const ALL_SECTIONS: readonly SidebarSection[] = [...sidebarSections, ...CORE_SIDEBAR_SECTIONS].sort((a, b) => a.order - b.order);

/** The section sidebar's blocks of a rail section (`SidebarSection.nav`), in order (module blocks and the app's own). */
export function sectionBlocks(nav: string | null | undefined, sections: readonly SidebarSection[] = ALL_SECTIONS): SidebarSection[] {
  return nav ? sections.filter((s) => s.nav === nav) : [];
}

export const SECTION_SIDEBAR_ID = 'section-sidebar';

// ---- org / project switcher ------------------------------------------------------------------------

/**
 * Org and project pickers. `bar`: compact, in the desktop top bar (always in view, whatever the
 * section and even with the sidebar hidden); `panel`: stacked, at the top of the phone drawer.
 */
export function OrgProjectSwitcher({ variant }: { variant: 'bar' | 'panel' }) {
  const { org, orgs, projects, project, setOrg, setProject, hasRole } = useSession();
  const [creating, setCreating] = useState(false);
  const bar = variant === 'bar';
  return (
    <div className={bar ? 'flex min-w-0 items-center gap-0.5' : 'space-y-1 px-2 pt-3'}>
      <Menu
        items={[{ type: 'label', label: shellMessages.t('sidebar.orgs') }, ...orgs.map((o) => ({ label: o.name, icon: o.id === org.id ? <Check /> : <Building2 />, onSelect: () => setOrg(o.id) }))]}
        trigger={(p) => (
          <button
            {...p}
            type="button"
            aria-label={shellMessages.t('sidebar.org', { name: org.name })}
            className={cn(
              'flex min-w-0 items-center text-left hover:bg-sidebar-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              bar ? 'h-7 gap-1.5 rounded-md px-1.5' : 'w-full gap-2.5 rounded-lg px-2 py-1.5',
            )}
          >
            <Logo className={bar ? 'size-5 shrink-0' : 'size-7 shrink-0'} />
            <span className={cn('min-w-0 truncate font-display font-extrabold tracking-[-0.01em] text-white', bar ? 'max-w-40 text-sm' : 'flex-1 text-base')}>{org.name}</span>
            <ChevronsUpDown className={cn('shrink-0 text-sidebar-muted', bar ? 'size-3.5' : 'size-4')} aria-hidden />
          </button>
        )}
      />
      {bar && (
        <span aria-hidden className="px-0.5 text-sm text-white/20">
          /
        </span>
      )}
      <Menu
        items={[
          { label: shellMessages.t('sidebar.allProjects'), icon: project === null ? <Check /> : <FolderKanban />, onSelect: () => setProject(null) },
          ...(projects.length ? [{ type: 'separator' as const }] : []),
          ...projects.map((p) => ({ label: p.name, icon: p.id === project?.id ? <Check /> : <FolderKanban />, onSelect: () => setProject(p.id) })),
          ...(hasRole('admin') ? [{ type: 'separator' as const }, { label: shellMessages.t('sidebar.newProject'), icon: <Plus />, onSelect: () => setCreating(true) }] : []),
        ]}
        trigger={(p) => (
          <button
            {...p}
            type="button"
            aria-label={shellMessages.t('sidebar.project', { name: project?.name ?? shellMessages.t('sidebar.allProjects') })}
            className={cn(
              'flex min-w-0 items-center gap-2 text-left text-sm text-sidebar-fg hover:bg-sidebar-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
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
    </div>
  );
}

const IS_MAC = detectMac();

/** Opens the ⌘K palette — discoverable entry point for people who don't know the shortcut. */
export function SearchButton({ variant }: { variant: 'bar' | 'panel' }) {
  const bar = variant === 'bar';
  return (
    <div className={bar ? 'shrink-0' : 'px-2 pt-2'}>
      <button
        type="button"
        aria-label={shellMessages.t('sidebar.search')}
        onClick={() => openCommandPalette('search')}
        className={cn(
          'flex items-center gap-2 rounded-lg bg-white/5 text-left text-sm text-sidebar-muted transition-colors hover:bg-sidebar-hover hover:text-sidebar-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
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

// ---- section content -------------------------------------------------------------------------------

/** true while the element scrolls and its end is out of view; drives the "more below" fade */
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

/** Title, filter switch (when a block declares filters) and the blocks of one rail section. */
function SectionContent({ item, blocks }: { item: NavItem; blocks: SidebarSection[] }) {
  const [listRef, moreBelow] = useMoreBelow<HTMLElement>();
  const [filter] = useSidebarFilter();
  const filtered = blocks.some((b) => b.filters);
  const shown = filtered ? blocks.filter((b) => filter === 'all' || b.filters?.includes(filter)) : blocks;
  const list = shown.map(({ id, component: Block }) => <Block key={id} />);
  return (
    <>
      <h2 className="truncate px-4 pt-3 pb-1 font-display text-[15px] font-extrabold tracking-[-0.01em] text-white">{item.label}</h2>
      {filtered && <SidebarFilters />}
      <nav
        ref={listRef}
        aria-label={item.label}
        data-more-below={moreBelow || undefined}
        className={cn(
          'mt-2 min-h-0 flex-1 space-y-4 overflow-y-auto px-2 pb-3 scrollbar-thin',
          // the list continues below the fold: fade the edge so it doesn't read as ending there
          moreBelow && '[mask-image:linear-gradient(to_bottom,#000_calc(100%-3rem),transparent)]',
        )}
      >
        {filtered ? (
          <div id={SIDEBAR_PANEL_ID} role="tabpanel" aria-labelledby={sidebarTabId(filter)} className="space-y-4">
            {list}
          </div>
        ) : (
          list
        )}
      </nav>
    </>
  );
}

/**
 * Desktop section sidebar next to the rail: only the active section's lists and navigation. Every
 * section has one (PLQ-445), so the content keeps the same width on every screen; it is hidden
 * (width → 0, `inert`) only when collapsed with ⌘\.
 */
export function SectionSidebar({ item, open }: { item: NavItem | null; open: boolean }) {
  const blocks = sectionBlocks(item?.to);
  const show = open && !!item && blocks.length > 0;
  // keep the last section's content while the panel slides shut
  const last = useRef<{ item: NavItem; blocks: SidebarSection[] } | null>(null);
  if (item && blocks.length) last.current = { item, blocks };
  const content = show ? { item: item!, blocks } : last.current;
  return (
    <div
      id={SECTION_SIDEBAR_ID}
      inert={!show}
      aria-hidden={!show || undefined}
      data-open={show || undefined}
      className={cn('h-full shrink-0 overflow-hidden transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none', show ? 'w-64' : 'w-0')}
    >
      {content && (
        <aside aria-label={shellMessages.t('sidebar.sectionPanel', { section: content.item.label })} className="flex h-full w-64 flex-col text-sidebar-fg">
          <SectionContent key={content.item.to} item={content.item} blocks={content.blocks} />
        </aside>
      )}
    </div>
  );
}

/**
 * Phone drawer: org/project switcher, search and the active section's lists — or the chat lists
 * when the section has none (the drawer is how phones reach conversations).
 */
export function DrawerSidebar({ item, chat, className }: { item: NavItem | null; chat: NavItem | null; className?: string }) {
  const own = sectionBlocks(item?.to);
  const [shownItem, blocks] = item && own.length ? [item, own] : chat ? [chat, sectionBlocks(chat.to)] : [null, []];
  return (
    <aside aria-label={shellMessages.t('sidebar.panel')} className={cn('flex h-full w-64 flex-col bg-sidebar text-sidebar-fg', className)}>
      {/* macOS phone-width window: room for the traffic lights */}
      <div className="titlebar-inset" data-tauri-drag-region />
      <OrgProjectSwitcher variant="panel" />
      <SearchButton variant="panel" />
      {shownItem && blocks.length > 0 && <SectionContent key={shownItem.to} item={shownItem} blocks={blocks} />}
    </aside>
  );
}
