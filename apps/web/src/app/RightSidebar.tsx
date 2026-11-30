import { useEffect, useLayoutEffect, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { PanelRight, PanelRightClose, PanelRightOpen, SlidersHorizontal, X } from 'lucide-react';
import type { NavItem, RightSidebarSection } from '@/module-api';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { Button, cn, Dialog, EmptyState } from '@/ui';
import { rightSidebarSections } from './modules';
import { registerRightPanelHost, RIGHT_PANEL_SHORTCUT, usePagePanelTitle, useRightPanel } from './right-panel';
import { TopBarButton } from './top-bar-slots';
import { shellMessages } from './messages';

/**
 * The right sidebar (PLQ-444): on every screen, the mirror of the left section sidebar. It shows the
 * screen's `<RightPanel>` content and the section's `rightSidebarSections` blocks for this path, or
 * a neutral empty state. Desktop: docked (own column on xl+, overlay below); phones: a sheet.
 */

const IS_MAC = detectMac();
export const RIGHT_SIDEBAR_ID = 'right-sidebar';
const TOGGLE_ID = 'right-sidebar-toggle';

/** The right sidebar's blocks for a section and path, in order. */
export function rightBlocks(nav: string | null | undefined, pathname: string, sections: readonly RightSidebarSection[] = rightSidebarSections): RightSidebarSection[] {
  return nav ? sections.filter((s) => s.nav === nav && (!s.match || s.match(pathname))) : [];
}

function useSidebarContent(section: NavItem) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const pageTitle = usePagePanelTitle();
  const blocks = rightBlocks(section.to, pathname);
  const title = pageTitle ?? blocks.find((b) => b.title)?.title ?? section.label;
  return { blocks, title, empty: pageTitle === null && blocks.length === 0 };
}

function Body({ blocks, empty }: { blocks: RightSidebarSection[]; empty: boolean }) {
  return (
    <>
      {/* the screen's own <RightPanel> content lands here */}
      <div ref={registerRightPanelHost} className="space-y-4 empty:hidden" />
      {blocks.map(({ id, component: Block }) => (
        <Block key={id} />
      ))}
      {empty && <EmptyState size="sm" icon={<SlidersHorizontal />} title={shellMessages.t('right.empty')} description={shellMessages.t('right.emptyBody')} />}
    </>
  );
}

/** The shell's right column (desktop) / sheet (phones). */
export function RightSidebar({ section }: { section: NavItem }) {
  const { open, setOpen, desktop } = useRightPanel();
  const { blocks, title, empty } = useSidebarContent(section);
  const panelRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);

  // focus: into the sidebar when the person opens it, back to the toggle when it closes with focus inside
  useLayoutEffect(() => {
    if (!desktop || wasOpen.current === open) {
      wasOpen.current = open;
      return;
    }
    wasOpen.current = open;
    const panel = panelRef.current;
    if (open) panel?.focus({ preventScroll: true });
    // the content unmounts on close, so focus that was inside has already fallen back to <body>
    else if (panel?.contains(document.activeElement) || document.activeElement === document.body) document.getElementById(TOGGLE_ID)?.focus();
  }, [open, desktop]);

  // a phone sheet closes when the screen changes
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    if (!desktop) setOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a navigation closes the sheet
  }, [pathname]);

  const close = () => setOpen(false);

  // Esc inside closes it — a native listener: page content arrives through a portal, so React's
  // synthetic events bubble to the page, not to this <aside>
  useEffect(() => {
    const panel = panelRef.current;
    if (!desktop || !panel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    panel.addEventListener('keydown', onKey);
    return () => panel.removeEventListener('keydown', onKey);
  }, [desktop, setOpen]);

  if (!desktop) {
    return (
      <Dialog open={open} onClose={close} title={title}>
        <div className="space-y-4">{open && <Body blocks={blocks} empty={empty} />}</div>
      </Dialog>
    );
  }

  return (
    <div
      data-right-sidebar
      data-open={open || undefined}
      className={cn(
        // narrow desktop: overlays the content from the right; xl+: its own column
        'absolute inset-y-0 right-0 z-30 overflow-hidden xl:static xl:z-auto',
        'transition-[width,translate,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
        open ? 'translate-x-0 shadow-pop xl:shadow-none' : 'pointer-events-none translate-x-full shadow-none xl:translate-x-0',
        open ? 'xl:w-[340px]' : 'xl:w-0',
      )}
    >
      <aside
        ref={panelRef}
        id={RIGHT_SIDEBAR_ID}
        aria-label={shellMessages.t('right.panelOf', { title })}
        tabIndex={-1}
        inert={!open}
        aria-hidden={!open || undefined}
        className="flex h-full w-[340px] max-w-[100vw] flex-col border-l border-border bg-bg outline-none"
      >
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-4">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={close}
            aria-label={shellMessages.t('right.close')}
            title={shellMessages.t('right.closeShortcut', { shortcut: formatShortcut(RIGHT_PANEL_SHORTCUT, IS_MAC) })}
          >
            <X className="size-4" />
          </Button>
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 scrollbar-thin">{open && <Body blocks={blocks} empty={empty} />}</div>
      </aside>
    </div>
  );
}

/** The top bar's toggle (desktop), at the far right — the mirror of the left sidebar's toggle. */
export function RightSidebarToggle({ section }: { section: NavItem }) {
  const { open, setOpen } = useRightPanel();
  const { title } = useSidebarContent(section);
  const label = open ? shellMessages.t('right.hide') : shellMessages.t('right.show');
  return (
    <TopBarButton
      id={TOGGLE_ID}
      aria-label={label}
      title={shellMessages.t('right.toggleTitle', { label, title, shortcut: formatShortcut(RIGHT_PANEL_SHORTCUT, IS_MAC) })}
      aria-controls={RIGHT_SIDEBAR_ID}
      aria-expanded={open}
      onClick={() => setOpen(!open)}
    >
      {open ? <PanelRightClose /> : <PanelRightOpen />}
    </TopBarButton>
  );
}

/** The phone header's button: opens the right sidebar as a sheet. */
export function RightSidebarPhoneButton() {
  const { toggle } = useRightPanel();
  return (
    <Button variant="ghost" size="icon" aria-label={shellMessages.t('right.panel')} aria-haspopup="dialog" onClick={toggle}>
      <PanelRight className="size-5" />
    </Button>
  );
}
