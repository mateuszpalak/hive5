import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Archive, ArchiveRestore, MoreHorizontal, Pencil, Plus, RotateCcw, X } from 'lucide-react';
import type { ChatConversationSummary, Id } from '@hive/contracts';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { Button, cn, CountBadge, Menu, type MenuItem } from '@/ui';
import { conversationLabel, MAIN_TAB_LABEL } from '../conversations';
import type { ConversationList } from '../types';

const IS_MAC = detectMac();
export const NEW_TAB_KEYS = 'mod+alt+t';
export const CLOSE_TAB_KEYS = 'mod+alt+w';

export interface ConversationTabsProps {
  list: ConversationList | undefined;
  /** tab on screen (null = the main tab) */
  activeId: Id | null;
  canWrite: boolean;
  creating?: boolean;
  onSelect(id: Id | null): void;
  onNew(): void;
  onRename(conversation: ChatConversationSummary, title: string): void;
  onClose(conversation: ChatConversationSummary): void;
  onArchive(conversation: ChatConversationSummary): void;
  /** closed or archived tab → open again */
  onReopen(conversation: ChatConversationSummary): void;
}

/** Tabs that are on the bar: not closed by me, not archived — plus the one on screen. */
export function openTabs(list: ConversationList | undefined, activeId: Id | null): ChatConversationSummary[] {
  return (list?.conversations ?? []).filter((c) => (!c.hidden && !c.archivedAt) || c.id === activeId);
}

/**
 * PLQ-407: tab bar of a private conversation — „Główna” (the existing history) and separate
 * conversations. Scrolls sideways on narrow screens; the ⋯ menu holds the tab actions and the
 * closed / archived tabs.
 */
export function ConversationTabs({ list, activeId, canWrite, creating, onSelect, onNew, onRename, onClose, onArchive, onReopen }: ConversationTabsProps) {
  const [renaming, setRenaming] = useState<Id | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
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

  const menu: MenuItem[] = [
    ...(active && canWrite
      ? ([
          { label: 'Zmień nazwę', icon: <Pencil />, onSelect: () => setRenaming(active.id) },
          { label: 'Zamknij kartę', icon: <X />, hint: formatShortcut(CLOSE_TAB_KEYS, IS_MAC), onSelect: () => onClose(active) },
          { label: 'Archiwizuj rozmowę', icon: <Archive />, onSelect: () => onArchive(active) },
        ] satisfies MenuItem[])
      : []),
    ...(active && !canWrite ? ([{ label: 'Zamknij kartę', icon: <X />, onSelect: () => onClose(active) }] satisfies MenuItem[]) : []),
    ...(active && (closed.length || archived.length) ? [{ type: 'separator' } as const] : []),
    ...(closed.length ? [{ type: 'label', label: 'Zamknięte karty' } as const, ...closed.map((c) => ({ label: conversationLabel(c), icon: <RotateCcw />, onSelect: () => onReopen(c) }))] : []),
    ...(archived.length ? [{ type: 'label', label: 'Archiwalne' } as const, ...archived.map((c) => ({ label: conversationLabel(c), icon: <ArchiveRestore />, onSelect: () => onReopen(c) }))] : []),
    ...(!active && !closed.length && !archived.length ? [{ label: 'Brak zamkniętych i archiwalnych rozmów', onSelect: () => {}, disabled: true }] : []),
  ];

  return (
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border pr-2 pl-2 md:pl-3">
      <div ref={scroller} role="tablist" aria-label="Rozmowy" className="flex min-w-0 [scrollbar-width:none] flex-1 items-center gap-0.5 overflow-x-auto">
        <Tab label={MAIN_TAB_LABEL} selected={activeId === null} unread={list?.main.unread ?? 0} mentions={list?.main.mentions ?? 0} onSelect={() => onSelect(null)} onKeyDown={(e) => onTabKey(e, 0)} />
        {tabs.map((c, i) =>
          renaming === c.id ? (
            <RenameInput
              key={c.id}
              initial={c.titleSource === 'manual' ? c.title : c.title || ''}
              onDone={(title) => {
                setRenaming(null);
                if (title !== null && title !== c.title) onRename(c, title);
              }}
            />
          ) : (
            <Tab
              key={c.id}
              label={conversationLabel(c)}
              selected={c.id === activeId}
              unread={c.unread}
              mentions={c.mentions}
              archived={Boolean(c.archivedAt)}
              onSelect={() => onSelect(c.id)}
              onKeyDown={(e) => onTabKey(e, i + 1)}
              onRename={canWrite ? () => setRenaming(c.id) : undefined}
              onClose={() => onClose(c)}
            />
          ),
        )}
      </div>
      {canWrite && (
        <Button variant="ghost" size="icon-sm" aria-label="Nowa rozmowa" title={`Nowa rozmowa (${formatShortcut(NEW_TAB_KEYS, IS_MAC)})`} onClick={onNew} loading={creating}>
          <Plus className="size-4" />
        </Button>
      )}
      <Menu
        align="end"
        items={menu}
        trigger={(p) => (
          <Button {...p} variant="ghost" size="icon-sm" aria-label="Karty rozmowy: opcje, zamknięte i archiwalne" title="Opcje kart, zamknięte i archiwalne">
            <MoreHorizontal className="size-4" />
          </Button>
        )}
      />
    </div>
  );
}

function Tab(props: {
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
  const { label, selected, unread, mentions, archived, onSelect, onKeyDown, onRename, onClose } = props;
  const showUnread = !selected && unread > 0;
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
          'flex h-8 max-w-[11rem] items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-accent/60 md:max-w-[14rem]',
          // the active tab keeps room for its close button; other tabs show it over their end on hover
          onClose && selected && 'pr-8',
          selected ? 'font-semibold text-fg' : showUnread ? 'font-semibold text-fg' : 'font-medium text-muted hover:text-fg',
        )}
      >
        {archived && <Archive className="size-3.5 shrink-0 text-muted" aria-hidden />}
        <span className="truncate">{label}</span>
        {showUnread && (mentions > 0 ? <CountBadge count={mentions} className="h-4 min-w-4 px-1 text-[10px]" /> : <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-label={`${unread} nieprzeczytanych`} />)}
      </button>
      {onClose && (
        <button
          type="button"
          aria-label={`Zamknij kartę „${label}”`}
          title="Zamknij kartę"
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

function RenameInput({ initial, onDone }: { initial: string; onDone(title: string | null): void }) {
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
      aria-label="Nazwa rozmowy"
      placeholder="Nazwa rozmowy"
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
      className="h-8 w-44 shrink-0 rounded-lg border border-accent bg-surface px-2.5 text-[13px] font-semibold text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
    />
  );
}
