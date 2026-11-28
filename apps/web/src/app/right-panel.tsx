import { useCallback, useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { Button, cn, Dialog } from '@/ui';
import { useSession } from './session';
import { TopBarButton, TopBarSlot } from './top-bar-slots';

/**
 * A screen's right panel (inspector) — e.g. the agent page's profile, limits and memory.
 *
 *  - desktop (md+): slides in from the right edge of the content area; on wide windows (xl+) it
 *    takes its own column (the content shrinks), below that it overlays the content. Toggled by
 *    the top bar's `panel` slot button and ⌥⌘\ (Ctrl+Alt+\). **Hidden by default**; the choice is
 *    remembered per user and panel on this device. Esc inside closes it; opening moves focus in,
 *    closing returns it to the toggle.
 *  - phones: the top bar doesn't render — the page shows its own button calling
 *    `useRightPanel(id).toggle()`, which opens the panel as a bottom sheet (not remembered).
 *
 * NOTE: no import of './modules' here — '@/shell' re-exports it.
 */

const IS_MAC = detectMac();
export const RIGHT_PANEL_SHORTCUT = 'mod+alt+\\';
const KEY = 'hive.rightPanel.open';
const DESKTOP_QUERY = '(min-width: 768px)';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ── desktop open state (persisted) ────────────────────────────────────────────────────────────
const cache = new Map<string, boolean>();
const storageKey = (id: string, userId: string) => `${KEY}.${id}.${userId}`;

function readOpen(id: string, userId: string): boolean {
  const key = storageKey(id, userId);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let value = false;
  try {
    value = localStorage.getItem(key) === '1';
  } catch {
    /* storage unavailable (private mode) */
  }
  cache.set(key, value);
  return value;
}

export function setRightPanelOpen(id: string, userId: string, open: boolean): void {
  const key = storageKey(id, userId);
  cache.set(key, open);
  try {
    if (open) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable (private mode) */
  }
  notify();
}

// ── phone sheet state (not persisted: a sheet shouldn't pop up on the next visit) ────────────
const sheets = new Map<string, boolean>();
function setSheetOpen(id: string, open: boolean) {
  sheets.set(id, open);
  notify();
}

// ── which panels are on screen (the shortcut toggles the newest) ─────────────────────────────
const mounted: string[] = [];
function mount(id: string) {
  mounted.push(id);
  return () => {
    const i = mounted.lastIndexOf(id);
    if (i >= 0) mounted.splice(i, 1);
    sheets.delete(id);
  };
}

/** ⌥⌘\ — toggles the right panel of the open screen; false when the screen has none. */
export function toggleActiveRightPanel(userId: string): boolean {
  const id = mounted.at(-1);
  if (!id) return false;
  setRightPanelOpen(id, userId, !readOpen(id, userId));
  return true;
}

// ── the host next to <main> (Shell) ──────────────────────────────────────────────────────────
let host: HTMLElement | null = null;
/** ref callback of the panel's place in the shell (right of `<main>`, above the status bar) */
export function registerRightPanelHost(el: HTMLElement | null): void {
  host = el;
  notify();
}

function subscribeMedia(listener: () => void) {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia(DESKTOP_QUERY);
  mq.addEventListener('change', listener);
  return () => mq.removeEventListener('change', listener);
}
const isDesktopNow = () => typeof window === 'undefined' || !window.matchMedia || window.matchMedia(DESKTOP_QUERY).matches;

export interface RightPanelState {
  /** shown — docked on desktop, as a sheet on phones */
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  /** desktop layout (md+): the toggle lives in the top bar; phones need a button in the page */
  desktop: boolean;
}

/** State of the right panel `id` (one per screen, e.g. 'agent'). */
export function useRightPanel(id: string): RightPanelState {
  const { user } = useSession();
  const desktop = useSyncExternalStore(subscribeMedia, isDesktopNow, () => true);
  const docked = useSyncExternalStore(
    subscribe,
    () => readOpen(id, user.id),
    () => false,
  );
  const sheet = useSyncExternalStore(
    subscribe,
    () => sheets.get(id) ?? false,
    () => false,
  );
  const open = desktop ? docked : sheet;
  const setOpen = useCallback((value: boolean) => (desktop ? setRightPanelOpen(id, user.id, value) : setSheetOpen(id, value)), [desktop, id, user.id]);
  const toggle = useCallback(() => setOpen(!open), [setOpen, open]);
  return { open, setOpen, toggle, desktop };
}

export interface RightPanelProps {
  /** stable id — the open state is remembered per id (and user) */
  id: string;
  /** heading of the panel; also names it in the toggle's tooltip */
  title: string;
  children: ReactNode;
}

/** The right panel of a screen — render it anywhere in the page; it places itself (see above). */
export function RightPanel({ id, title, children }: RightPanelProps) {
  const { open, setOpen, desktop } = useRightPanel(id);
  const target = useSyncExternalStore(
    subscribe,
    () => host,
    () => null,
  );
  const panelId = `right-panel-${useId().replace(/:/g, '')}`;
  const headingId = `${panelId}-title`;
  const panelRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);

  useEffect(() => mount(id), [id]);

  // focus: into the panel when the person opens it, back to the toggle when it closes with focus inside
  useLayoutEffect(() => {
    if (!desktop || wasOpen.current === open) {
      wasOpen.current = open;
      return;
    }
    wasOpen.current = open;
    const panel = panelRef.current;
    if (open) panel?.focus({ preventScroll: true });
    else if (panel?.contains(document.activeElement)) toggleRef.current?.focus();
  }, [open, desktop]);

  const close = () => setOpen(false);

  if (!desktop) {
    return (
      <Dialog open={open} onClose={close} title={title}>
        <div className="space-y-4">{children}</div>
      </Dialog>
    );
  }

  const label = open ? 'Ukryj panel' : 'Pokaż panel';
  const panel = (
    <div
      data-right-panel={id}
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
        id={panelId}
        aria-labelledby={headingId}
        tabIndex={-1}
        inert={!open}
        aria-hidden={!open || undefined}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.defaultPrevented) return;
          e.preventDefault();
          e.stopPropagation();
          close();
        }}
        className="flex h-full w-[340px] max-w-[100vw] flex-col border-l border-border bg-bg outline-none"
      >
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-4">
          <h2 id={headingId} className="min-w-0 flex-1 truncate text-sm font-semibold">
            {title}
          </h2>
          <Button variant="ghost" size="icon-sm" onClick={close} aria-label="Zamknij panel" title={`Zamknij panel (${formatShortcut(RIGHT_PANEL_SHORTCUT, IS_MAC)})`}>
            <X className="size-4" />
          </Button>
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 scrollbar-thin">{children}</div>
      </aside>
    </div>
  );

  return (
    <>
      <TopBarSlot name="panel">
        <TopBarButton
          ref={toggleRef}
          aria-label={label}
          title={`${label} „${title}” (${formatShortcut(RIGHT_PANEL_SHORTCUT, IS_MAC)})`}
          aria-controls={panelId}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? <PanelRightClose /> : <PanelRightOpen />}
        </TopBarButton>
      </TopBarSlot>
      {target ? createPortal(panel, target) : panel}
    </>
  );
}

/** test helper */
export function resetRightPanelState(): void {
  cache.clear();
  sheets.clear();
  mounted.length = 0;
}
