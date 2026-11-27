import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, Spinner } from '@/ui';
import { markdownToPlain } from '@/lib/plain-text';
import { buildRows, firstUnreadId, type NameLookup } from '../format';
import type { ChatMessage, Directory } from '../types';
import { MessageItem, type MessageActions } from './MessageItem';

export interface MessageListProps {
  messages: ChatMessage[];
  lookup: NameLookup;
  directory: Directory | undefined;
  actions: MessageActions;
  canWrite: boolean;
  canModerate: boolean;
  /** "Nowe" divider position */
  lastReadAt?: string | null;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  highlightId?: Id | null;
  header?: ReactNode;
  empty?: ReactNode;
  inThread?: boolean;
  /** changes when the conversation changes (resets scroll) */
  resetKey: string;
}

const NEAR_BOTTOM_PX = 120;

/** Scrollable message list: sticks to the bottom, loads older pages at the top, keeps the scroll anchor. */
export function MessageList(props: MessageListProps) {
  const { messages, lookup, directory, actions, canWrite, canModerate, lastReadAt, hasMore, loadingMore, onLoadMore, highlightId, header, empty, inThread, resetKey } = props;
  const { user } = useSession();
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prevHeight = useRef(0);
  const prevFirstId = useRef<string | null>(null);
  const prevLastId = useRef<string | null>(null);
  const [showJump, setShowJump] = useState(false);
  // the "Nowe" divider is fixed when the conversation opens (messages arriving later are not "new")
  const anchor = useRef<{ key: string; id: string | null } | null>(null);
  if (anchor.current?.key !== resetKey) anchor.current = { key: resetKey, id: firstUnreadId(messages, user.id, lastReadAt) };
  const unreadFromId = anchor.current.id;

  const rows = useMemo(() => buildRows(messages, { unreadFromId }), [messages, unreadFromId]);
  // replies also sent to the channel: what their thread is about, unless the thread is right above
  const threadNotes = useMemo(() => {
    const notes = new Map<Id, string | null>();
    if (inThread) return notes;
    const byId = new Map(messages.map((m) => [m.id, m]));
    messages.forEach((m, i) => {
      if (!m.threadId || !m.alsoSentToChannel) return;
      const prev = messages[i - 1];
      const above = prev && (prev.id === m.threadId || prev.threadId === m.threadId);
      const root = byId.get(m.threadId);
      notes.set(m.id, above || !root || root.deletedAt ? null : markdownToPlain(root.body).slice(0, 60) || null);
    });
    return notes;
  }, [messages, inThread]);

  useLayoutEffect(() => {
    atBottom.current = true;
    prevFirstId.current = null;
    prevLastId.current = null;
    setShowJump(false);
  }, [resetKey]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const first = messages[0]?.id ?? null;
    const last = messages.at(-1)?.id ?? null;
    if (prevFirstId.current && first !== prevFirstId.current && last === prevLastId.current) {
      // older messages were prepended → keep the visual anchor
      el.scrollTop += el.scrollHeight - prevHeight.current;
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    } else if (last !== prevLastId.current) {
      const lastMsg = messages.at(-1);
      if (lastMsg?.author.kind === 'user' && lastMsg.author.id === user.id) el.scrollTop = el.scrollHeight;
      else setShowJump(true);
    }
    prevHeight.current = el.scrollHeight;
    prevFirstId.current = first;
    prevLastId.current = last;
  }, [messages, user.id]);

  // follow streaming text growth when at the bottom
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const inner = el.firstElementChild;
    if (!inner) return;
    const ro = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight;
      prevHeight.current = el.scrollHeight;
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  // scroll a highlighted message into view
  useEffect(() => {
    if (!highlightId) return;
    const node = scroller.current?.querySelector(`[data-message-id="${CSS.escape(highlightId)}"]`);
    if (node) {
      atBottom.current = false;
      node.scrollIntoView({ block: 'center' });
    }
  }, [highlightId, messages.length]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = distance < NEAR_BOTTOM_PX;
    if (atBottom.current) setShowJump(false);
    if (el.scrollTop < 300 && hasMore && !loadingMore) onLoadMore?.();
  };

  const jump = () => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    atBottom.current = true;
    setShowJump(false);
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto overscroll-contain scrollbar-thin" role="log" aria-live="polite" aria-label="Wiadomości">
        <div className="flex min-h-full flex-col justify-end pb-2">
          {hasMore ? (
            <div className="flex justify-center py-3">{loadingMore ? <Spinner /> : <Button variant="ghost" size="sm" onClick={onLoadMore}>Wczytaj starsze</Button>}</div>
          ) : (
            header
          )}
          {messages.length === 0 && empty}
          {rows.map((row) => {
            if (row.type === 'day')
              return (
                <div key={row.key} className="sticky top-0 z-10 flex items-center gap-3 px-4 py-2 md:px-5">
                  <div className="h-px flex-1 bg-border" />
                  <span className="rounded-full border border-border bg-surface px-3 py-0.5 text-xs font-medium text-muted first-letter:uppercase">{row.label}</span>
                  <div className="h-px flex-1 bg-border" />
                </div>
              );
            if (row.type === 'unread')
              return (
                <div key={row.key} className="flex items-center gap-2 px-4 py-1 md:px-5" role="separator" aria-label="Nowe wiadomości">
                  <div className="h-px flex-1 bg-danger/60" />
                  <span className="text-xs font-semibold text-danger">Nowe</span>
                </div>
              );
            return (
              <MessageItem
                key={row.key}
                message={row.message}
                compact={row.compact}
                lookup={lookup}
                directory={directory}
                actions={actions}
                canWrite={canWrite}
                canModerate={canModerate}
                highlighted={row.message.id === highlightId}
                threadRootPreview={threadNotes.get(row.message.id) ?? null}
                {...(inThread ? { inThread } : {})}
              />
            );
          })}
        </div>
      </div>
      {showJump && (
        <Button variant="primary" size="sm" onClick={jump} className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-pop" icon={<ArrowDown className="size-4" />}>
          Nowe wiadomości
        </Button>
      )}
    </div>
  );
}
