import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Archive, ArchiveRestore, Check, ChevronDown, MoreHorizontal, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { ChatConversationSummary, Id } from '@hive/contracts';
import { TopBarButton, detectMac, formatShortcut } from '@/shell';
import { Button, cn, CountBadge, Menu, Spinner, type MenuItem } from '@/ui';
import { conversationLabel, mainTabLabel } from '../conversations';
import type { ConversationList } from '../types';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

const IS_MAC = detectMac();
export const NEW_TAB_KEYS = 'mod+alt+t';
export const CLOSE_TAB_KEYS = 'mod+alt+w';

export interface ConversationTabsProps {
  list: ConversationList | undefined;
  /** tab on screen (null = the main tab) */
  activeId: Id | null;
  canWrite: boolean;
  creating?: boolean;
  /**
   * `strip` (default): a compact bar above the messages (phones);
   * `bar`: browser-style tabs in the desktop window's title bar (the top bar's center slot).
   */
  variant?: 'strip' | 'bar';
  /** `bar`: who the conversation is with: the avatar on each tab, the name on the active one */
  peer?: { name: string; avatar: ReactNode };
  className?: string;
  onSelect(id: Id | null): void;
  onNew(): void;
  onRename(conversation: ChatConversationSummary, title: string): void;
  onClose(conversation: ChatConversationSummary): void;
  onArchive(conversation: ChatConversationSummary): void;
  /** closed or archived tab → open again */
  onReopen(conversation: ChatConversationSummary): void;
  /**
   * PLQ-638 (D88): delete for good (asks first). Only given when I am the only person in the
   * conversation (the others are agents): the active tab and the archived ones offer it.
   */
  onDelete?: (conversation: ChatConversationSummary) => void;
}

/** Tabs that are on the bar: not closed by me, not archived; plus the one on screen. */
export function openTabs(list: ConversationList | undefined, activeId: Id | null): ChatConversationSummary[] {
  return (list?.conversations ?? []).filter((c) => (!c.hidden && !c.archivedAt) || c.id === activeId);
}

/**
 * PLQ-407: tabs of a private conversation: "Main" (the existing history) and separate
 * conversations. Scroll sideways when they don't fit; the menu next to them holds the tab actions,
 * every open tab (to reach the ones scrolled away) and the closed / archived tabs.
 */
export function ConversationTabs(props: ConversationTabsProps) {
  const { list, activeId, canWrite, creating, variant = 'strip', peer, className, onSelect, onNew, onRename, onClose, onArchive, onReopen, onDelete } = props;
  const bar = variant === 'bar';
  const [renaming, setRenaming] = useState<Id | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fades = useScrollFades(scroller);
  const tabs = openTabs(list, activeId);
  const active = tabs.find((c) => c.id === activeId) ?? null;
  const closed = (list?.conversations ?? []).filter((c) => c.hidden && !c.archivedAt && c.id !== activeId);
  const archived = (list?.conversations ?? []).filter((c) => c.archivedAt && c.id !== activeId);

  // keep the tab on screen visible in the scrolling bar
  useEffect(() => {
    const el = scroller.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId, tabs.length]);

  const ids: (Id | null)[] = [null, ...tabs.map((c) => c.id)];
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length;
    onSelect(ids[next] ?? null);
    requestAnimationFrame(() => scroller.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus());
  };

  const reopenItems = (items: ChatConversationSummary[], icon: ReactNode, deletable = false): MenuItem[] =>
    items.map((c) => ({
      label: conversationLabel(c),
      icon,
      onSelect: () => onReopen(c),
      ...(deletable && onDelete ? { action: { label: tr('tabs.deleteNamed', { name: conversationLabel(c) }), icon: <Trash2 />, danger: true, onSelect: () => onDelete(c) } } : {}),
    }));
  const deleteItem: MenuItem[] = active && onDelete ? [{ label: tr('tabs.delete'), icon: <Trash2 />, danger: true, onSelect: () => onDelete(active) }] : [];
  const menu: MenuItem[] = [
    ...(active && canWrite
      ? ([
          { label: tr('tabs.rename'), icon: <Pencil />, onSelect: () => setRenaming(active.id) },
          { label: tr('tabs.close'), icon: <X />, hint: formatShortcut(CLOSE_TAB_KEYS, IS_MAC), onSelect: () => onClose(active) },
          { label: tr('tabs.archive'), icon: <Archive />, onSelect: () => onArchive(active) },
          ...deleteItem,
        ] satisfies MenuItem[])
      : []),
    ...(active && !canWrite ? ([{ label: tr('tabs.close'), icon: <X />, onSelect: () => onClose(active) }, ...deleteItem] satisfies MenuItem[]) : []),
    // the title bar has no room for a scrollbar: every open tab is one click away here
    ...(bar && tabs.length
      ? ([
          ...(active ? [{ type: 'separator' } as const] : []),
          { type: 'label', label: tr('tabs.open') },
          ...[null, ...tabs].map((c, i) => ({
            label: c ? conversationLabel(c) : mainTabLabel(),
            icon: (c?.id ?? null) === activeId ? <Check /> : <span aria-hidden className="block size-4" />,
            hint: i < 9 ? formatShortcut(`mod+alt+${i + 1}`, IS_MAC) : undefined,
            onSelect: () => onSelect(c?.id ?? null),
          })),
        ] satisfies MenuItem[])
      : []),
    ...((active || (bar && tabs.length)) && (closed.length || archived.length) ? [{ type: 'separator' } as const] : []),
    ...(closed.length ? [{ type: 'label', label: tr('tabs.closed') } as const, ...reopenItems(closed, <RotateCcw />)] : []),
    ...(archived.length ? [{ type: 'label', label: tr('tabs.archived') } as const, ...reopenItems(archived, <ArchiveRestore />, true)] : []),
    ...(!active && !closed.length && !archived.length && !(bar && tabs.length) ? [{ label: tr('tabs.none'), onSelect: () => {}, disabled: true }] : []),
  ];

  const tabProps = (c: ChatConversationSummary | null, index: number) => ({
    bar,
    peer,
    label: c ? conversationLabel(c) : mainTabLabel(),
    selected: (c?.id ?? null) === activeId,
    unread: c ? c.unread : (list?.main.unread ?? 0),
    mentions: c ? c.mentions : (list?.main.mentions ?? 0),
    archived: Boolean(c?.archivedAt),
    onSelect: () => onSelect(c?.id ?? null),
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => onTabKey(e, index),
    onRename: c && canWrite ? () => setRenaming(c.id) : undefined,
    onClose: c ? () => onClose(c) : undefined,
  });

  const tabEls = [
    <Tab key="main" {...tabProps(null, 0)} />,
    ...tabs.map((c, i) =>
      renaming === c.id ? (
        <RenameInput
          key={c.id}
          bar={bar}
          initial={c.title || ''}
          onDone={(title) => {
            setRenaming(null);
            if (title !== null && title !== c.title) onRename(c, title);
          }}
        />
      ) : (
        <Tab key={c.id} {...tabProps(c, i + 1)} />
      ),
    ),
  ];

  const menuLabel = tr('tabs.menu');
  if (bar) {
    return (
      <div className={cn('flex h-full min-w-0 items-center gap-0.5', className)}>
        <div
          ref={scroller}
          role="tablist"
          aria-label={tr('tabs.list')}
          onScroll={fades.update}
          // a mouse wheel scrolls the tabs sideways
          onWheel={(e) => {
            if (scroller.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) scroller.current.scrollLeft += e.deltaY;
          }}
          style={fadeMask(fades)}
          className="flex h-full min-w-0 [scrollbar-width:none] items-center gap-0.5 overflow-x-auto [&::-webkit-scrollbar]:hidden"
        >
          {tabEls}
        </div>
        {canWrite && (
          <TopBarButton aria-label={tr('tabs.new')} title={tr('tabs.newTitle', { keys: formatShortcut(NEW_TAB_KEYS, IS_MAC) })} onClick={onNew} disabled={creating} aria-busy={creating || undefined}>
            {creating ? <Spinner className="size-3.5" /> : <Plus />}
          </TopBarButton>
        )}
        <Menu
          align="start"
          items={menu}
          trigger={(p) => (
            <TopBarButton {...p} aria-label={menuLabel} title={tr('tabs.allTitle')}>
              <ChevronDown />
            </TopBarButton>
          )}
        />
      </div>
    );
  }

  return (
    <div className={cn('flex h-10 shrink-0 items-center gap-1 border-b border-border pr-2 pl-2 md:pl-3', className)}>
      <div ref={scroller} role="tablist" aria-label={tr('tabs.list')} className="flex min-w-0 [scrollbar-width:none] flex-1 items-center gap-0.5 overflow-x-auto">
        {tabEls}
      </div>
      {canWrite && (
        <Button variant="ghost" size="icon-sm" aria-label={tr('tabs.new')} title={tr('tabs.newTitle', { keys: formatShortcut(NEW_TAB_KEYS, IS_MAC) })} onClick={onNew} loading={creating}>
          <Plus className="size-4" />
        </Button>
      )}
      <Menu
        align="end"
        items={menu}
        trigger={(p) => (
          <Button {...p} variant="ghost" size="icon-sm" aria-label={menuLabel} title={tr('tabs.optionsTitle')}>
            <MoreHorizontal className="size-4" />
          </Button>
        )}
      />
    </div>
  );
}

type Fades = { left: boolean; right: boolean; update: () => void };

/** whether the scroller has tabs hidden past its left / right edge */
function useScrollFades(ref: RefObject<HTMLElement | null>): Fades {
  const [state, setState] = useState({ left: false, right: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setState((s) => (s.left === left && s.right === right ? s : { left, right }));
  }, [ref]);
  useLayoutEffect(() => {
    const el = ref.current;
    update();
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    // tabs coming and going change the content width, not the scroller's
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [ref, update]);
  return { ...state, update };
}

const FADE = '28px';
function fadeMask({ left, right }: Fades): CSSProperties | undefined {
  if (!left && !right) return undefined;
  const mask = `linear-gradient(to right, ${left ? 'transparent' : '#000'}, #000 ${left ? FADE : '0px'}, #000 calc(100% - ${right ? FADE : '0px'}), ${right ? 'transparent' : '#000'})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

function Tab(props: {
  bar: boolean;
  peer?: { name: string; avatar: ReactNode };
  label: string;
  selected: boolean;
  unread: number;
  mentions: number;
  archived?: boolean;
  onSelect(): void;
  onKeyDown(e: KeyboardEvent<HTMLButtonElement>): void;
  onRename?: () => void;
  onClose?: () => void;
}) {
  const { bar, peer, label, selected, unread, mentions, archived, onSelect, onKeyDown, onRename, onClose } = props;
  const showUnread = !selected && unread > 0;
  const unreadMark =
    showUnread &&
    (mentions > 0 ? (
      <CountBadge count={mentions} className="h-4 min-w-4 px-1 text-[10px] shadow-none" />
    ) : (
      <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-label={tr('tabs.unread', { count: unread })} />
    ));

  if (bar) {
    return (
      <div
        role="presentation"
        className={cn(
          'group relative flex h-7 shrink-0 items-center rounded-md transition-colors duration-150',
          selected ? 'bg-sidebar-active shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)]' : 'hover:bg-sidebar-hover',
        )}
      >
        <button
          type="button"
          role="tab"
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          title={peer ? `${peer.name} · ${label}` : label}
          onClick={onSelect}
          onKeyDown={onKeyDown}
          onDoubleClick={onRename}
          className={cn(
            'flex h-7 items-center gap-1.5 rounded-md pr-2.5 pl-1.5 text-[13px] whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring',
            selected ? 'max-w-[18rem]' : 'max-w-[11rem]',
            onClose && selected && 'pr-7',
            selected ? 'text-sidebar-ink' : showUnread ? 'font-medium text-sidebar-fg' : 'text-sidebar-muted group-hover:text-sidebar-fg',
          )}
        >
          {peer && (
            <span aria-hidden className={cn('flex shrink-0 transition-opacity', !selected && 'opacity-70 group-hover:opacity-100')}>
              {peer.avatar}
            </span>
          )}
          {archived && <Archive className="size-3.5 shrink-0 opacity-70" aria-hidden />}
          <span className="min-w-0 truncate">
            {selected && peer && (
              <span aria-hidden className="font-semibold">
                {peer.name}
                <span className="px-1 font-normal text-sidebar-muted">·</span>
              </span>
            )}
            <span className={cn(selected && peer && 'text-sidebar-fg')}>{label}</span>
          </span>
          {unreadMark}
        </button>
        {onClose && (
          <button
            type="button"
            aria-label={tr('tabs.closeTab', { name: label })}
            title={tr('tabs.closeTitle', { keys: formatShortcut(CLOSE_TAB_KEYS, IS_MAC) })}
            onClick={onClose}
            tabIndex={selected ? 0 : -1}
            className={cn(
              'absolute top-1/2 right-1 grid size-5 -translate-y-1/2 place-items-center rounded text-sidebar-muted transition-opacity hover:bg-sidebar-ink/10 hover:text-sidebar-ink focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              selected ? 'opacity-100' : 'bg-sidebar-hover opacity-0 group-hover:opacity-100',
            )}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div role="presentation" className={cn('group relative flex shrink-0 items-center rounded-lg transition-colors', selected ? 'bg-surface-2' : 'hover:bg-surface-2/70')}>
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        title={label}
        onClick={onSelect}
        onKeyDown={onKeyDown}
        onDoubleClick={onRename}
        className={cn(
          'flex h-8 max-w-[11rem] pointer-coarse:h-control-md items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-accent/60 md:max-w-[14rem]',
          // the active tab keeps room for its close button; other tabs show it over their end on hover
          onClose && selected && 'pr-8',
          selected ? 'font-semibold text-fg' : showUnread ? 'font-semibold text-fg' : 'font-medium text-muted hover:text-fg',
        )}
      >
        {archived && <Archive className="size-3.5 shrink-0 text-muted" aria-hidden />}
        <span className="truncate">{label}</span>
        {unreadMark}
      </button>
      {onClose && (
        <button
          type="button"
          aria-label={tr('tabs.closeTab', { name: label })}
          title={tr('tabs.close')}
          onClick={onClose}
          tabIndex={selected ? 0 : -1}
          className={cn(
            'absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded-md text-muted transition-opacity hover:bg-surface hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:outline-none',
            selected ? 'opacity-100' : 'bg-surface-2 opacity-0 group-hover:opacity-100 max-md:hidden',
          )}
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function RenameInput({ initial, bar, onDone }: { initial: string; bar: boolean; onDone(title: string | null): void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (title: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(title);
  };
  return (
    <input
      autoFocus
      aria-label={tr('tabs.name')}
      placeholder={tr('tabs.name')}
      maxLength={80}
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(value.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(value.trim());
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      }}
      className={cn(
        'shrink-0 outline-none',
        bar
          ? 'h-7 w-44 rounded-md border border-accent bg-sidebar-hover px-2 text-[13px] text-sidebar-ink placeholder:text-sidebar-muted selection:bg-accent/40 focus-visible:ring-2 focus-visible:ring-accent/40'
          : 'h-8 w-44 rounded-lg border border-accent bg-surface px-2.5 text-[13px] font-semibold text-fg focus-visible:ring-2 focus-visible:ring-accent/40',
      )}
    />
  );
}
