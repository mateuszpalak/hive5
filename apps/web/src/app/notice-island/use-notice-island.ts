import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
} from 'react';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { isLinkOnScreen } from '@/lib/links';
import { detectMac, isEditableTarget, matchesShortcut } from '@/lib/shortcuts';
import { usePresence } from '@/ui';
import type { IslandNotice } from '../../module-api';
import { clearNotices, currentNotice, dismissNotice, NOTICE_AUTO_DISMISS_MS, setNoticeEngaged, stepNotice, useNoticeState, type NoticeState } from './store';

const IS_MAC = detectMac();
export const NOTICE_SHORTCUT = 'mod+alt+n';

export type IslandMode = 'collapsed' | 'hover' | 'open';
type SetMode = Dispatch<SetStateAction<IslandMode>>;

const HOVER_OPEN_MS = 280;

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

function useShownNotice(state: NoticeState) {
  const liveNotice = currentNotice(state);
  const [lastNotice, setLastNotice] = useState(liveNotice);
  if (liveNotice && liveNotice !== lastNotice) setLastNotice(liveNotice);
  const island = usePresence<HTMLDivElement>(liveNotice !== null);
  const notice = liveNotice ?? (island.mounted ? lastNotice : null);
  return { liveNotice, island, notice };
}

function useIslandRefs() {
  const rootRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const focusAfterOpen = useRef(false);
  return { rootRef, pillRef, bodyRef, returnFocus, hoverTimer, focusAfterOpen };
}

type IslandRefs = ReturnType<typeof useIslandRefs>;

function useDismissOnScreen(list: NoticeState['list'], here: string) {
  useEffect(() => {
    for (const n of list) if (isLinkOnScreen(n.link, here)) dismissNotice(n.key);
  }, [list, here]);
}

function useEngaged(engaged: boolean) {
  useEffect(() => {
    setNoticeEngaged(engaged);
    return () => setNoticeEngaged(false);
  }, [engaged]);
}

function useAutoDismiss(list: NoticeState['list'], notice: IslandNotice | null, engaged: boolean, visible: boolean) {
  const noticeKey = notice?.key;
  const sticky = notice?.sticky ?? true;
  const queuedMessages = list
    .filter((n) => !n.sticky)
    .map((n) => n.key)
    .join(' ');
  useEffect(() => {
    if (!noticeKey || engaged || !visible) return;
    const doomed = sticky ? queuedMessages.split(' ').filter(Boolean) : [noticeKey];
    if (!doomed.length) return;
    const timer = setTimeout(() => doomed.forEach(dismissNotice), NOTICE_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [noticeKey, sticky, queuedMessages, engaged, visible]);
}

interface FocusFollowInput {
  noticeKey: string | undefined;
  mode: IslandMode;
  focusWithin: boolean;
  setMode: SetMode;
  setHovering: Dispatch<SetStateAction<boolean>>;
  setFocusWithin: Dispatch<SetStateAction<boolean>>;
  rootRef: IslandRefs['rootRef'];
  pillRef: IslandRefs['pillRef'];
  returnFocus: IslandRefs['returnFocus'];
}

function useFocusFollowsNotice({ noticeKey, mode, focusWithin, setMode, setHovering, setFocusWithin, rootRef, pillRef, returnFocus }: FocusFollowInput) {
  const hadFocus = useRef(false);
  hadFocus.current = focusWithin;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  useEffect(() => {
    if (noticeKey) {
      const lost = document.activeElement === null || document.activeElement === document.body;
      if ((hadFocus.current || (lost && modeRef.current === 'open')) && !rootRef.current?.contains(document.activeElement)) pillRef.current?.focus();
      return;
    }
    setMode('collapsed');
    setHovering(false);
    setFocusWithin(false);
    if (hadFocus.current) {
      const back = returnFocus.current;
      if (back?.isConnected) back.focus();
      else document.getElementById('main')?.focus();
    }
    returnFocus.current = null;
  }, [noticeKey, setMode, setHovering, setFocusWithin, rootRef, pillRef, returnFocus]);
}

function useFocusAfterOpen(mode: IslandMode, noticeKey: string | undefined, bodyRef: IslandRefs['bodyRef'], focusAfterOpen: IslandRefs['focusAfterOpen']) {
  useEffect(() => {
    if (mode !== 'open' || !focusAfterOpen.current) return;
    focusAfterOpen.current = false;
    const body = bodyRef.current;
    const field = body?.querySelector<HTMLElement>('textarea:not([disabled]), input[type="text"]:not([disabled])');
    (field ?? body)?.focus({ preventScroll: true });
  }, [mode, noticeKey, bodyRef, focusAfterOpen]);
}

function useCollapseOnOutsidePointer(mode: IslandMode, setMode: SetMode, rootRef: IslandRefs['rootRef']) {
  useEffect(() => {
    if (mode !== 'open') return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMode('collapsed');
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [mode, setMode, rootRef]);
}

function useOpenShortcut(hasNotice: boolean, openCard: () => void) {
  useEffect(() => {
    if (!hasNotice) return;
    const onKey = (e: KeyboardEvent) => {
      if (!matchesShortcut(e, NOTICE_SHORTCUT, IS_MAC)) return;
      e.preventDefault();
      openCard();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
}

function useClearOnUnmount(hoverTimer: IslandRefs['hoverTimer']) {
  useEffect(
    () => () => {
      clearTimeout(hoverTimer.current);
      clearNotices();
    },
    [hoverTimer],
  );
}

function cardActions(refs: IslandRefs, setMode: SetMode) {
  const rememberReturn = () => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && !refs.rootRef.current?.contains(active)) refs.returnFocus.current = active;
  };
  const openCard = () => {
    rememberReturn();
    refs.focusAfterOpen.current = true;
    setMode('open');
  };
  const collapse = (restoreFocus: boolean) => {
    setMode('collapsed');
    if (restoreFocus) refs.pillRef.current?.focus();
  };
  return { openCard, collapse };
}

interface SectionHandlerInput {
  refs: IslandRefs;
  open: boolean;
  count: number;
  hovering: boolean;
  setMode: SetMode;
  setHovering: Dispatch<SetStateAction<boolean>>;
  setFocusWithin: Dispatch<SetStateAction<boolean>>;
  collapse: (restoreFocus: boolean) => void;
}

function sectionHandlers({ refs, open, count, hovering, setMode, setHovering, setFocusWithin, collapse }: SectionHandlerInput) {
  const { rootRef, hoverTimer, returnFocus } = refs;
  return {
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.nativeEvent.stopImmediatePropagation();
        if (open) collapse(true);
        else {
          const back = returnFocus.current;
          if (back?.isConnected) back.focus();
          else (document.activeElement as HTMLElement | null)?.blur();
        }
        return;
      }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && count > 1 && !isEditableTarget(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if ((e.target as HTMLElement).closest('[role="radiogroup"], [role="group"]')) return;
        e.preventDefault();
        stepNotice(e.key === 'ArrowRight' ? 1 : -1);
      }
    },
    onPointerEnter: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType !== 'mouse') return;
      setHovering(true);
      clearTimeout(hoverTimer.current);
      hoverTimer.current = setTimeout(() => setMode((m) => (m === 'collapsed' ? 'hover' : m)), HOVER_OPEN_MS);
    },
    onPointerLeave: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType !== 'mouse') return;
      setHovering(false);
      clearTimeout(hoverTimer.current);
      if (!rootRef.current?.contains(document.activeElement)) setMode((m) => (m === 'hover' ? 'collapsed' : m));
    },
    onFocus: () => setFocusWithin(true),
    onBlur: (e: ReactFocusEvent<HTMLElement>) => {
      if (rootRef.current?.contains(e.relatedTarget as Node | null)) return;
      setFocusWithin(false);
      if (!hovering) setMode((m) => (m === 'hover' ? 'collapsed' : m));
    },
  };
}

export function useNoticeIsland() {
  const state = useNoticeState();
  const router = useRouter();
  const here = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });
  const { liveNotice, island, notice } = useShownNotice(state);
  const count = state.list.length;
  const index = notice ? state.list.findIndex((n) => n.key === notice.key) : -1;
  const [mode, setMode] = useState<IslandMode>('collapsed');
  const [hovering, setHovering] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const refs = useIslandRefs();
  const visible = usePageVisible();
  const bodyId = useId();
  const titleId = useId();
  const open = mode !== 'collapsed';
  const engaged = open || hovering || focusWithin;
  useDismissOnScreen(state.list, here);
  useEngaged(engaged);
  useAutoDismiss(state.list, notice, engaged, visible);
  const { rootRef, pillRef, returnFocus } = refs;
  useFocusFollowsNotice({ noticeKey: notice?.key, mode, focusWithin, setMode, setHovering, setFocusWithin, rootRef, pillRef, returnFocus });
  useFocusAfterOpen(mode, notice?.key, refs.bodyRef, refs.focusAfterOpen);
  useCollapseOnOutsidePointer(mode, setMode, rootRef);
  const { openCard, collapse } = cardActions(refs, setMode);
  useOpenShortcut(Boolean(notice), openCard);
  useClearOnUnmount(refs.hoverTimer);
  const handlers = sectionHandlers({ refs, open, count, hovering, setMode, setHovering, setFocusWithin, collapse });
  const openSource = () => {
    if (!notice?.link) return;
    const link = notice.link;
    dismissNotice(notice.key);
    setMode('collapsed');
    router.history.push(link);
  };
  return { state, liveNotice, island, notice, count, index, mode, open, refs, bodyId, titleId, handlers, openCard, collapse, openSource };
}

export type NoticeIslandModel = ReturnType<typeof useNoticeIsland>;
