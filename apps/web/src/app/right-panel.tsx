import { useCallback, useEffect, useId, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useSession } from './session';

/**
 * The right sidebar's state and the page side of it (PLQ-444) — the mirror of the left section
 * sidebar. The column itself is drawn by the shell (`RightSidebar`) on every screen:
 *
 *  - desktop (md+): docked at the right edge of the content; on wide windows (xl+) it takes its own
 *    column (the content shrinks), below that it overlays the content. Toggled by the top bar's
 *    button and ⌥⌘\ (Ctrl+Alt+\); **hidden by default**, remembered per user on this device (one
 *    switch for the whole app, like ⌘\ for the left sidebar).
 *  - phones: a sheet opened from the phone header's button (not remembered).
 *
 * What it shows: the screen's own `<RightPanel title>` content (needs the page's state: a selected
 * node, the open entity …) and the blocks modules register for the section (`rightSidebarSections`,
 * route-derived: the agent's profile, a document's links …). Nothing for a screen → a neutral empty
 * state. Pages keep an in-page stand-in while `useRightSidebarOpen()` is false.
 *
 * NOTE: no import of './modules' here — '@/shell' re-exports it.
 */

export const RIGHT_PANEL_SHORTCUT = 'mod+alt+\\';
const KEY = 'hive.rightSidebar.open';
const DESKTOP_QUERY = '(min-width: 768px)';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ── desktop open state (persisted per user) ──────────────────────────────────────────────────
const cache = new Map<string, boolean>();

function readOpen(userId: string): boolean {
  const hit = cache.get(userId);
  if (hit !== undefined) return hit;
  let value = false;
  try {
    value = localStorage.getItem(`${KEY}.${userId}`) === '1';
  } catch {
    /* storage unavailable (private mode) */
  }
  cache.set(userId, value);
  return value;
}

export function setRightSidebarOpen(userId: string, open: boolean): void {
  cache.set(userId, open);
  try {
    if (open) localStorage.setItem(`${KEY}.${userId}`, '1');
    else localStorage.removeItem(`${KEY}.${userId}`);
  } catch {
    /* storage unavailable (private mode) */
  }
  notify();
}

/** ⌥⌘\ — shows / hides the right sidebar (every screen has one). */
export function toggleRightSidebar(userId: string): void {
  setRightSidebarOpen(userId, !readOpen(userId));
}

// ── phone sheet state (not persisted: a sheet shouldn't pop up on the next visit) ────────────
let sheet = false;
export function setRightSheetOpen(open: boolean): void {
  sheet = open;
  notify();
}

// ── the screen's own content: <RightPanel> portals into the host the shell mounts while open ──
let host: HTMLElement | null = null;
const titles: { key: string; title: string }[] = [];

/** ref callback of the place for page content inside the open sidebar (RightSidebar) */
export function registerRightPanelHost(el: HTMLElement | null): void {
  host = el;
  notify();
}

/** the newest mounted page panel's title (`null`: the screen brings no content of its own) */
export function usePagePanelTitle(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => titles.at(-1)?.title ?? null,
    () => null,
  );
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
  /** desktop layout (md+): docked and toggled from the top bar; phones: a sheet from the header */
  desktop: boolean;
}

/** The right sidebar's state (desktop: remembered per user; phones: the sheet). */
export function useRightPanel(): RightPanelState {
  const { user } = useSession();
  const desktop = useSyncExternalStore(subscribeMedia, isDesktopNow, () => true);
  const docked = useSyncExternalStore(
    subscribe,
    () => readOpen(user.id),
    () => false,
  );
  const sheetOpen = useSyncExternalStore(
    subscribe,
    () => sheet,
    () => false,
  );
  const open = desktop ? docked : sheetOpen;
  const setOpen = useCallback((value: boolean) => (desktop ? setRightSidebarOpen(user.id, value) : setRightSheetOpen(value)), [desktop, user.id]);
  const toggle = useCallback(() => setOpen(!open), [setOpen, open]);
  return { open, setOpen, toggle, desktop };
}

/**
 * Is the right sidebar docked open on desktop? Pages show their in-page stand-in (the details,
 * definition, inspector they moved into the sidebar) only while this is false — phones always.
 */
export function useRightSidebarOpen(): boolean {
  const { open, desktop } = useRightPanel();
  return desktop && open;
}

export interface RightPanelProps {
  /** heading of the sidebar while this screen is open (e.g. „Profil agenta”, „Szczegóły kroku”) */
  title: string;
  children: ReactNode;
}

/**
 * A screen's content for the right sidebar — render it anywhere in the page. The children mount
 * only while the sidebar is open (docked or as the phone sheet), so a page can show the same
 * component in place as a stand-in while it's closed without mounting it twice.
 */
export function RightPanel({ title, children }: RightPanelProps) {
  const key = useId();
  const target = useSyncExternalStore(
    subscribe,
    () => host,
    () => null,
  );
  useEffect(() => {
    titles.push({ key, title });
    notify();
    return () => {
      const i = titles.findIndex((t) => t.key === key);
      if (i >= 0) titles.splice(i, 1);
      notify();
    };
  }, [key, title]);
  return target ? createPortal(children, target) : null;
}

/** test helper */
export function resetRightPanelState(): void {
  cache.clear();
  sheet = false;
  titles.length = 0;
  host = null;
}
