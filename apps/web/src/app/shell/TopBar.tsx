import { Fragment } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { Menu as MenuIcon, PanelLeftClose, PanelLeftOpen, Search, SquarePen } from 'lucide-react';
import type { NavItem } from '@/module-api';
import { openCommandPalette } from '@/lib/commands';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { ModuleSlot } from '@/lib/slots';
import { Button, cn, Kbd } from '@/ui';
import { registerTopBarSlot, TopBarButton } from '../top-bar-slots';
import { shellMessages } from '../messages';
import { isSectionView, useNoViews } from './nav';
import { segmentLabel, useBreadcrumbTrail, type BreadcrumbSegment } from './breadcrumb';
import { useActiveView } from './SectionPanel';
import { PANEL_TOGGLE_SHORTCUT, SECTION_PANEL_ID } from './layout';

const IS_MAC = detectMac();

const centerRef = registerTopBarSlot('center');
const actionsRef = registerTopBarSlot('actions');

const CRUMB_LINK = 'truncate text-muted transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

function Crumb({ segment, last }: { segment: BreadcrumbSegment; last: boolean }) {
  if (last) {
    return (
      <span aria-current="page" className="min-w-0 truncate text-ink">
        {segmentLabel(segment)}
      </span>
    );
  }
  if (typeof segment === 'string') return <span className="min-w-0 truncate text-muted">{segment}</span>;
  return (
    <Link to={segment.to as never} params={segment.params as never} search={segment.search as never} className={cn('min-w-0', CRUMB_LINK)}>
      {segment.label}
    </Link>
  );
}

function Breadcrumb({ item, collapsed }: { item: NavItem; collapsed: boolean }) {
  const useViews = item.useViews ?? useNoViews;
  const views = useViews();
  const active = useActiveView(views);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const tail = useBreadcrumbTrail();
  const segments: readonly BreadcrumbSegment[] = tail ?? (active ? [active.label] : []);
  if (!collapsed && isSectionView(item, views, pathname)) {
    return (
      <nav aria-label={shellMessages.t('topbar.breadcrumb')} className="sr-only">
        <span aria-current="page">{[item.label, ...segments.map(segmentLabel)].join(' / ')}</span>
      </nav>
    );
  }
  return (
    <nav aria-label={shellMessages.t('topbar.breadcrumb')} className="flex min-w-0 shrink items-center gap-2 text-sm">
      {segments.length || tail ? (
        <Link to={item.to as never} className={cn('shrink-0', CRUMB_LINK)}>
          {item.label}
        </Link>
      ) : (
        <span className="truncate text-ink">{item.label}</span>
      )}
      {segments.map((segment, i) => (
        <Fragment key={i}>
          <span aria-hidden className="shrink-0 text-subtle">
            /
          </span>
          <Crumb segment={segment} last={i === segments.length - 1} />
        </Fragment>
      ))}
      {tail?.length === 0 && (
        <span aria-hidden className="shrink-0 text-subtle">
          /
        </span>
      )}
    </nav>
  );
}

function SearchButton() {
  return (
    <button
      type="button"
      aria-label={shellMessages.t('sidebar.search')}
      onClick={() => openCommandPalette('search')}
      className="flex h-control-md shrink-0 items-center gap-2 rounded-sm border border-line bg-panel px-2 text-left text-sm text-muted transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:w-60"
    >
      <Search className="size-3.5 shrink-0" aria-hidden />
      <span className="hidden min-w-0 flex-1 truncate lg:inline">{shellMessages.t('topbar.search')}</span>
      <span className="hidden lg:inline-flex">
        <Kbd>{formatShortcut('mod+k', IS_MAC)}</Kbd>
      </span>
    </button>
  );
}

export function TopBar({ item, collapsed, onTogglePanel }: { item: NavItem | null; collapsed: boolean; onTogglePanel: () => void }) {
  const label = collapsed ? shellMessages.t('sidebar.expand') : shellMessages.t('sidebar.collapse');
  return (
    <header data-tauri-drag-region className={cn('hidden h-topbar shrink-0 items-center gap-2.5 border-b border-line pr-3 pl-2 md:flex lg:pr-5', collapsed && 'titlebar-pad-rail')}>
      {item && (
        <TopBarButton aria-label={label} title={`${label} (${formatShortcut(PANEL_TOGGLE_SHORTCUT, IS_MAC)})`} aria-controls={SECTION_PANEL_ID} aria-expanded={!collapsed} onClick={onTogglePanel}>
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </TopBarButton>
      )}
      {item && <Breadcrumb key={item.to} item={item} collapsed={collapsed} />}
      <div ref={centerRef} data-top-bar-slot="center" className="flex h-full min-w-0 flex-1 items-center gap-1" />
      <div ref={actionsRef} data-top-bar-slot="actions" className="flex shrink-0 items-center gap-1 empty:hidden" />
      <div data-top-bar-cluster="fixed" className="flex shrink-0 items-center gap-2.5">
        <ModuleSlot name="shell.topbar.before-search" props={{ variant: 'bar' }} />
        <SearchButton />
        <ModuleSlot name="shell.topbar.end" props={{ variant: 'bar' }} />
      </div>
    </header>
  );
}

export function PhoneTopBar({ item, onOpenPanel }: { item: NavItem | null; onOpenPanel: () => void }) {
  return (
    <header className="titlebar-pad flex h-13 shrink-0 items-center gap-1 border-b border-line bg-bg px-2 safe-area-pad md:hidden">
      <Button variant="ghost" size="icon" aria-label={shellMessages.t('nav.menu')} aria-controls={SECTION_PANEL_ID} onClick={onOpenPanel}>
        <MenuIcon className="size-5" />
      </Button>
      <span className="min-w-0 flex-1 truncate text-base font-semibold text-ink">{item?.label}</span>
      <ModuleSlot name="shell.topbar.before-search" props={{ variant: 'mobile' }} />
      <Button variant="ghost" size="icon" aria-label={shellMessages.t('nav.search')} onClick={() => openCommandPalette('search')}>
        <Search className="size-5" />
      </Button>
      <ModuleSlot name="shell.topbar.end" props={{ variant: 'mobile' }} />
      <Button variant="ghost" size="icon" aria-label={shellMessages.t('nav.newMessage')} onClick={() => openCommandPalette('new-message')}>
        <SquarePen className="size-5" />
      </Button>
    </header>
  );
}
