import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, AtSign } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { useSession, markdownToPlain } from '@/shell';
import { Button, cn, Spinner } from '@/ui';
import { buildRows, firstUnreadId, type NameLookup } from '../format';
import type { ChatMessage, Directory } from '../types';
import { MessageItem, type MessageActions } from './MessageItem';
import { jumpLabel, summarizeUnseen } from '../unseen';
import { CHAT_COLUMN, chatFrameProps, useChatAppearance } from '../appearance/appearance';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

export interface MessageListProps {
  messages: ChatMessage[];
  lookup: NameLookup;
  directory: Directory | undefined;
  actions: MessageActions;
  canWrite: boolean;
  canModerate: boolean;
  /** "New" divider position */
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
/** room left above a long reply that stops the follow (the sticky day label sits there) */
const READ_FROM_TOP_PX = 44;

function offsetIn(el: HTMLElement, node: Element): number {
  return node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
}

/** Scrollable message list: sticks to the bottom, loads older pages at the top, keeps the scroll anchor. */
export function MessageList(props: MessageListProps) {
  const { messages, lookup, directory, actions, canWrite, canModerate, lastReadAt, hasMore, loadingMore, onLoadMore, highlightId, header, empty, inThread, resetKey } = props;
  const { user } = useSession();
  const [appearance] = useChatAppearance();
  const frame = chatFrameProps(appearance);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prevHeight = useRef(0);
  const prevFirstId = useRef<string | null>(null);
  const prevLastId = useRef<string | null>(null);
  const [showJump, setShowJump] = useState(false);
  // U3: messages that arrived below while I read higher up
  const [unseen, setUnseen] = useState<Id[]>([]);
  // agent reply that arrived while I followed the bottom: once it is taller than the view, the
  // follow stops at its beginning so it reads from the top instead of yanking to its end
  const followReply = useRef<Id | null>(null);
  // a smooth jump to the bottom is under way (its scroll events must not bring the button back)
  const jumping = useRef(0);
  // the "New" divider is fixed when the conversation opens (messages arriving later are not "new")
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
    followReply.current = null;
    setShowJump(false);
    setUnseen([]);
  }, [resetKey]);

  /** keep to the bottom unless the reply being followed would scroll past its own beginning */
  const follow = (el: HTMLDivElement) => {
    const id = followReply.current;
    const node = id ? el.querySelector(`[data-message-id="${CSS.escape(id)}"]`) : null;
    if (node) {
      const top = offsetIn(el, node) - READ_FROM_TOP_PX;
      if (top < el.scrollHeight - el.clientHeight) {
        el.scrollTop = top;
        atBottom.current = false;
        followReply.current = null;
        setShowJump(true);
        return;
      }
    }
    el.scrollTop = el.scrollHeight;
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const first = messages[0]?.id ?? null;
    const last = messages.at(-1)?.id ?? null;
    if (prevFirstId.current && first !== prevFirstId.current && last === prevLastId.current) {
      // older messages were prepended → keep the visual anchor
      el.scrollTop += el.scrollHeight - prevHeight.current;
    } else if (atBottom.current) {
      const lastMsg = messages.at(-1);
      if (last !== prevLastId.current && prevLastId.current) followReply.current = lastMsg?.author.kind === 'agent' ? lastMsg.id : null;
      follow(el);
    } else if (last !== prevLastId.current) {
      const lastMsg = messages.at(-1);
      if (lastMsg?.author.kind === 'user' && lastMsg.author.id === user.id) {
        el.scrollTop = el.scrollHeight;
        atBottom.current = true;
        followReply.current = null;
        setUnseen([]);
        setShowJump(false);
      } else {
        const from = messages.findIndex((m) => m.id === prevLastId.current);
        const fresh = (from >= 0 ? messages.slice(from + 1) : lastMsg ? [lastMsg] : []).filter((m) => !(m.author.kind === 'user' && m.author.id === user.id)).map((m) => m.id);
        if (fresh.length) setUnseen((u) => [...u, ...fresh.filter((id) => !u.includes(id))]);
        setShowJump(true);
      }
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
      if (atBottom.current) follow(el);
      prevHeight.current = el.scrollHeight;
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  // scroll a highlighted message into view
  useEffect(() => {
    if (!highlightId) return;
    const node = scroller.current?.querySelector(`[data-message-id="${CSS.escape(highlightId)}"]`);
    const el = scroller.current;
    if (node && el) {
      atBottom.current = false;
      followReply.current = null;
      // a long message opened from a link starts at its beginning
      if ((node as HTMLElement).offsetHeight > el.clientHeight * 0.8) el.scrollTop = offsetIn(el, node) - READ_FROM_TOP_PX;
      else node.scrollIntoView({ block: 'center' });
      setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight >= NEAR_BOTTOM_PX);
    }
  }, [highlightId, messages.length]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = distance < NEAR_BOTTOM_PX;
    if (atBottom.current) {
      jumping.current = 0;
      setShowJump(false);
      setUnseen((u) => (u.length ? [] : u));
    } else if (distance > el.clientHeight && Date.now() > jumping.current) setShowJump(true);
    if (el.scrollTop < 300 && hasMore && !loadingMore) onLoadMore?.();
  };

  const jump = () => {
    const el = scroller.current;
    if (!el) return;
    jumping.current = Date.now() + 1500;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    atBottom.current = true;
    followReply.current = null;
    setShowJump(false);
    setUnseen([]);
  };
  const summary = useMemo(() => summarizeUnseen(messages, unseen, user.id, lookup), [messages, unseen, user.id, lookup]);

  return (
    <div {...frame} className={cn('relative min-h-0 flex-1', frame.className)}>
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto overscroll-contain scrollbar-thin" role="log" aria-live="polite" aria-label={tr('list.label')}>
        <div className={cn('flex min-h-full flex-col justify-end pb-2', inThread ? 'w-full' : CHAT_COLUMN)}>
          {hasMore ? (
            <div className="flex justify-center py-3">
              {loadingMore ? (
                <Spinner />
              ) : (
                <Button variant="ghost" size="sm" onClick={onLoadMore}>
                  {tr('list.older')}
                </Button>
              )}
            </div>
          ) : (
            header
          )}
          {messages.length === 0 && empty}
          {rows.map((row) => {
            if (row.type === 'day')
              return (
                // D70: small muted text in the middle; a pill of the plane's own tone keeps it readable while it sticks
                <div key={row.key} className="sticky top-0 z-10 flex justify-center px-4 pt-3 pb-1 md:px-5" data-chat-day="">
                  <span className="rounded-full bg-bg px-2.5 py-0.5 text-xs font-medium text-muted first-letter:uppercase">{row.label}</span>
                </div>
              );
            if (row.type === 'unread')
              return (
                <div key={row.key} className="flex items-center gap-2 px-4 py-1 md:px-5" role="separator" aria-label={tr('list.newMessages')}>
                  <div className="h-px flex-1 bg-danger/60" />
                  <span className="text-xs font-semibold text-danger">{tr('list.new')}</span>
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
      {(showJump || summary.count > 0) && (
        <Button
          variant={summary.mentionsMe ? 'danger' : summary.count ? 'primary' : 'outline'}
          size="sm"
          onClick={jump}
          aria-label={jumpLabel(summary)}
          title={jumpLabel(summary)}
          data-testid="jump-to-latest"
          className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 animate-pop-in rounded-full pr-2.5 pl-3 shadow-pop"
          icon={summary.mentionsMe ? <AtSign className="size-4" /> : <ArrowDown className="size-4" />}
        >
          {tr('list.jump')}
          {summary.count > 0 && (
            <span className={cn('ml-0.5 min-w-5 rounded-full px-1.5 text-center text-xs leading-5 font-semibold tabular-nums', summary.mentionsMe ? 'bg-white/20' : 'bg-accent-fg/10')} aria-hidden>
              {summary.count > 99 ? '99+' : summary.count}
            </span>
          )}
        </Button>
      )}
    </div>
  );
}
