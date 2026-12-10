import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useRouter, useRouterState } from '@tanstack/react-router';
import {
  AtSign,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Hand,
  Handshake,
  Hourglass,
  ListChecks,
  MessageCircle,
  MessagesSquare,
  Signpost,
  SquareTerminal,
  X,
  type LucideIcon,
} from 'lucide-react';
import { isLinkOnScreen } from '@/lib/links';
import { detectMac, isEditableTarget, matchesShortcut } from '@/lib/shortcuts';
import { ModuleSlot } from '@/lib/slots';
import { Badge, Button, cn, Collapse, CountBadge, usePresence } from '@/ui';
import type { NoticeKind, NoticeSlotProps } from '../../module-api';
import { clearNotices, currentNotice, dismissNotice, NOTICE_AUTO_DISMISS_MS, setNoticeEngaged, stepNotice, useNoticeState } from './store';
import { formatTime, lazyRecord } from '@/lib/i18n';
import { noticeMessages } from './messages';

const IS_MAC = detectMac();
export const NOTICE_SHORTCUT = 'mod+alt+n';

const ICON: Record<NoticeKind, LucideIcon> = {
  mention: AtSign,
  dm: MessageCircle,
  thread: MessagesSquare,
  approval: Hand,
  handoff: Handshake,
  decision: Hand,
  choice: ListChecks,
  herdr: SquareTerminal,
  orca: SquareTerminal,
  rex: SquareTerminal,
  agent_decisions: Signpost,
  agent_waiting: Hourglass,
};

const KIND_LABEL: Readonly<Record<NoticeKind, string>> = lazyRecord(
  ['mention', 'dm', 'thread', 'approval', 'handoff', 'decision', 'choice', 'herdr', 'orca', 'rex', 'agent_decisions', 'agent_waiting'],
  (k) => noticeMessages.t(`kind.${k}`),
);

type Mode = 'collapsed' | 'hover' | 'open';

const HOVER_OPEN_MS = 280;

function timeLabel(iso: string): string {
  const d = new Date(iso);
  return formatTime(d);
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

export function NoticeIsland() {
  const state = useNoticeState();
  const router = useRouter();
  const here = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });
  const liveNotice = currentNotice(state);
  const [lastNotice, setLastNotice] = useState(liveNotice);
  if (liveNotice && liveNotice !== lastNotice) setLastNotice(liveNotice);
  const island = usePresence<HTMLDivElement>(liveNotice !== null);
  const notice = liveNotice ?? (island.mounted ? lastNotice : null);
  const count = state.list.length;
  const index = notice ? state.list.findIndex((n) => n.key === notice.key) : -1;

  const [mode, setMode] = useState<Mode>('collapsed');
  const [hovering, setHovering] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const focusAfterOpen = useRef(false);
  const visible = usePageVisible();
  const bodyId = useId();
  const titleId = useId();

  const open = mode !== 'collapsed';
  const engaged = open || hovering || focusWithin;

  useEffect(() => {
    for (const n of state.list) if (isLinkOnScreen(n.link, here)) dismissNotice(n.key);
  }, [state.list, here]);

  useEffect(() => {
    setNoticeEngaged(engaged);
    return () => setNoticeEngaged(false);
  }, [engaged]);

  const noticeKey = notice?.key;
  const sticky = notice?.sticky ?? true;
  const queuedMessages = state.list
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
  }, [noticeKey]);

  useEffect(() => {
    if (mode !== 'open' || !focusAfterOpen.current) return;
    focusAfterOpen.current = false;
    const body = bodyRef.current;
    const field = body?.querySelector<HTMLElement>('textarea:not([disabled]), input[type="text"]:not([disabled])');
    (field ?? body)?.focus({ preventScroll: true });
  }, [mode, noticeKey]);

  useEffect(() => {
    if (mode !== 'open') return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMode('collapsed');
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [mode]);

  const rememberReturn = () => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && !rootRef.current?.contains(active)) returnFocus.current = active;
  };

  const openCard = () => {
    rememberReturn();
    focusAfterOpen.current = true;
    setMode('open');
  };

  const collapse = (restoreFocus: boolean) => {
    setMode('collapsed');
    if (restoreFocus) pillRef.current?.focus();
  };

  const hasNotice = Boolean(notice);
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

  useEffect(
    () => () => {
      clearTimeout(hoverTimer.current);
      clearNotices();
    },
    [],
  );

  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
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
  };

  const openSource = () => {
    if (!notice?.link) return;
    const link = notice.link;
    dismissNotice(notice.key);
    setMode('collapsed');
    router.history.push(link);
  };

  const slotProps: NoticeSlotProps | null = notice ? { notice, onResolved: () => dismissNotice(notice.key) } : null;
  const Icon = notice ? ICON[notice.kind] : AtSign;

  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {state.announce && <span key={state.announce.seq}>{noticeMessages.t('announce', { text: state.announce.text })}</span>}
      </div>
      {notice && slotProps && (
        <div ref={island.ref} inert={!liveNotice} className="notice-island-anchor pointer-events-none fixed inset-x-2 z-[45] flex justify-center md:inset-x-0">
          <section
            ref={rootRef}
            data-state={island.state}
            aria-labelledby={titleId}
            data-notice-island={mode}
            data-notice-kind={notice.kind}
            onKeyDown={onKeyDown}
            onPointerEnter={(e) => {
              if (e.pointerType !== 'mouse') return;
              setHovering(true);
              clearTimeout(hoverTimer.current);
              hoverTimer.current = setTimeout(() => setMode((m) => (m === 'collapsed' ? 'hover' : m)), HOVER_OPEN_MS);
            }}
            onPointerLeave={(e) => {
              if (e.pointerType !== 'mouse') return;
              setHovering(false);
              clearTimeout(hoverTimer.current);
              if (!rootRef.current?.contains(document.activeElement)) setMode((m) => (m === 'hover' ? 'collapsed' : m));
            }}
            onFocus={() => setFocusWithin(true)}
            onBlur={(e) => {
              if (rootRef.current?.contains(e.relatedTarget as Node | null)) return;
              setFocusWithin(false);
              if (!hovering) setMode((m) => (m === 'hover' ? 'collapsed' : m));
            }}
            className={cn(
              'group/notice notice-island pointer-events-auto relative flex w-full flex-col overflow-hidden rounded-[20px] bg-sidebar text-sidebar-fg shadow-pop ring-1 ring-white/10 transition-[width] duration-200 ease-(--ease-out-pop)',
              open ? 'md:w-[min(28rem,calc(100vw-2rem))]' : 'md:w-auto md:max-w-[min(26rem,calc(100vw-2rem))]',
            )}
          >
            <div className="on-chrome flex h-10 shrink-0 items-center gap-1 pr-1">
              <button
                ref={pillRef}
                type="button"
                aria-expanded={open}
                aria-controls={open ? bodyId : undefined}
                title={open ? noticeMessages.t('collapse') : noticeMessages.t('expand')}
                onClick={() => (mode === 'open' ? collapse(true) : openCard())}
                className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-[20px] pr-2 pl-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span className="relative grid size-7 shrink-0 place-items-center">
                  <span className="peer grid place-items-center empty:hidden">
                    <ModuleSlot name="notice.avatar" props={slotProps} />
                  </span>
                  <span aria-hidden className="hidden size-7 place-items-center rounded-full bg-sidebar-active text-sidebar-fg peer-empty:grid">
                    <Icon className="size-4" />
                  </span>
                </span>
                <span key={notice.key} id={titleId} className="min-w-0 flex-1 animate-fade-in truncate text-sm leading-5">
                  {open ? (
                    <>
                      <span className="font-medium text-white">{KIND_LABEL[notice.kind]}</span>
                      <span className="sr-only">: {notice.title}</span>
                    </>
                  ) : (
                    <>
                      <span className="sr-only">{KIND_LABEL[notice.kind]}: </span>
                      <span className="font-medium text-white">{notice.title}</span>
                    </>
                  )}
                  {!open && notice.body && <span className="text-sidebar-muted"> · {notice.body}</span>}
                </span>
                {notice.sticky && <Hand className="size-4 shrink-0 text-accent" aria-label={noticeMessages.t('waiting')} role="img" />}
                {!open && count > 1 && <CountBadge count={count} className="shadow-none" />}
                {!open && count > 1 && <span className="sr-only">{noticeMessages.t('queued', { count })}</span>}
              </button>
              {open && count > 1 && (
                <div className="flex shrink-0 items-center" role="group" aria-label={noticeMessages.t('queue')}>
                  <IslandIconButton label={noticeMessages.t('prev')} onClick={() => stepNotice(-1)}>
                    <ChevronLeft />
                  </IslandIconButton>
                  <span className="min-w-9 text-center text-xs text-sidebar-muted tabular-nums" aria-live="off">
                    {index + 1}/{count}
                  </span>
                  <IslandIconButton label={noticeMessages.t('next')} onClick={() => stepNotice(1)}>
                    <ChevronRight />
                  </IslandIconButton>
                </div>
              )}
              {open && (
                <>
                  <IslandIconButton label={noticeMessages.t('collapseEsc')} onClick={() => collapse(true)} className="max-md:hidden">
                    <ChevronUp />
                  </IslandIconButton>
                  <IslandIconButton label={noticeMessages.t('dismiss')} onClick={() => dismissNotice(notice.key)}>
                    <X />
                  </IslandIconButton>
                </>
              )}
            </div>

            <Collapse open={open}>
              <div
                ref={bodyRef}
                id={bodyId}
                tabIndex={-1}
                aria-label={notice.title}
                className="max-h-[min(32rem,calc(100dvh-6rem))] overflow-y-auto bg-surface p-3 text-fg outline-none scrollbar-thin"
              >
                <div className="mb-2 flex items-start gap-2">
                  <p className="min-w-0 flex-1 text-sm leading-5 font-semibold text-balance break-words text-fg">{notice.title}</p>
                  <time dateTime={notice.createdAt} className="shrink-0 pt-px text-xs text-muted tabular-nums">
                    {timeLabel(notice.createdAt)}
                  </time>
                </div>
                {notice.sticky && (
                  <Badge tone="waiting" className="mb-2 group-has-[[data-notice-replaces-body]]/notice:hidden">
                    {noticeMessages.t('waiting')}
                  </Badge>
                )}
                {notice.body && <p className="mb-3 line-clamp-4 text-sm break-words whitespace-pre-line text-fg group-has-[[data-notice-replaces-body]]/notice:hidden">{notice.body}</p>}
                <div className="space-y-2 empty:hidden">
                  <ModuleSlot name="notice.actions" props={slotProps} />
                </div>
                <div className="mt-3 flex items-center gap-2 border-t border-border pt-2.5">
                  {notice.link && (
                    <Button size="sm" variant="outline" icon={<ExternalLink className="size-4" />} onClick={openSource}>
                      {noticeMessages.t('open')}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => dismissNotice(notice.key)}>
                    {notice.sticky ? noticeMessages.t('later') : noticeMessages.t('hide')}
                  </Button>
                  <span className="ml-auto text-xs text-subtle pointer-coarse:hidden">{noticeMessages.t('escCollapses')}</span>
                </div>
              </div>
            </Collapse>
          </section>
        </div>
      )}
    </>
  );
}

function IslandIconButton({ label, onClick, children, className }: { label: string; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'grid size-control-sm shrink-0 place-items-center rounded-full text-sidebar-muted transition-colors [&>svg]:size-4',
        'hover:bg-sidebar-hover hover:text-white focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        className,
      )}
    >
      {children}
    </button>
  );
}
