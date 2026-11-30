import { useId, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { useTyping } from '@/shell';
import { Button, Spinner } from '@/ui';
import { replyLabel, type NameLookup } from '../format';
import { useThread } from '../hooks';
import { useSendMessage } from '../useChatActions';
import type { Directory } from '../types';
import { Composer } from './Composer';
import { MessageItem, type MessageActions } from './MessageItem';
import { MessageList } from './MessageList';
import { ThreadFollowMenu } from './ThreadFollowMenu';
import { TypingLine } from './TypingLine';
import { useAgentBatching } from '../store';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

export interface ThreadPanelProps {
  channelId: Id;
  rootId: Id;
  title: string;
  lookup: NameLookup;
  directory: Directory | undefined;
  actions: MessageActions;
  canWrite: boolean;
  canModerate: boolean;
  highlightId?: Id | null;
  onClose: () => void;
  /** v3: label of the "also send" checkbox (null = hidden, e.g. archived) */
  alsoSendLabel?: string | null;
  /** PLQ-407: tab of the DM the thread lives in */
  conversationId?: Id | null;
}

/** Thread side panel (full-screen sheet on phones). */
export function ThreadPanel({
  channelId,
  rootId,
  title,
  lookup,
  directory,
  actions,
  canWrite,
  canModerate,
  highlightId,
  onClose,
  alsoSendLabel = tr('thread.alsoSend'),
  conversationId = null,
}: ThreadPanelProps) {
  const thread = useThread(rootId);
  const [alsoSend, setAlsoSend] = useState(false);
  const alsoSendId = useId();
  const sendReply = useSendMessage(channelId, rootId, { alsoSendToChannel: alsoSend, conversationId });
  // the checkbox applies to one reply (like a chat app)
  const send = async (body: string, attachments: Parameters<typeof sendReply>[1]) => {
    const ok = await sendReply(body, attachments);
    if (ok) setAlsoSend(false);
    return ok;
  };
  const typing = useTyping(channelId, rootId);
  const batching = useAgentBatching(channelId, rootId, null);
  const replies = useMemo(() => thread.data?.replies ?? [], [thread.data]);
  const threadActions = useMemo<MessageActions>(() => {
    const { onReply: _drop, ...rest } = actions;
    return rest;
  }, [actions]);

  return (
    <aside
      aria-label={tr('thread.label')}
      className="fixed inset-0 z-30 flex flex-col bg-bg safe-area-pad md:static md:inset-auto md:z-auto md:w-[min(420px,40vw)] md:shrink-0 md:border-l md:border-border md:bg-surface md:pt-0 md:pb-0"
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold">{tr('thread.label')}</h2>
          <p className="truncate text-xs text-muted">{title}</p>
        </div>
        {thread.data && <ThreadFollowMenu rootId={thread.data.root.id} state={thread.data.subscription?.state ?? 'none'} />}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={tr('thread.close')}>
          <X className="size-4" />
        </Button>
      </header>
      {thread.isLoading ? (
        <div className="grid flex-1 place-items-center">
          <Spinner />
        </div>
      ) : thread.isError || !thread.data ? (
        <div className="grid flex-1 place-items-center p-6 text-center text-sm text-muted">{tr('thread.loadFailed')}</div>
      ) : (
        <>
          <MessageList
            resetKey={rootId}
            messages={replies}
            lookup={lookup}
            directory={directory}
            actions={threadActions}
            canWrite={canWrite}
            canModerate={canModerate}
            highlightId={highlightId ?? null}
            inThread
            header={
              <div className="border-b border-border pb-2">
                <MessageItem message={thread.data.root} compact={false} lookup={lookup} directory={directory} actions={threadActions} canWrite={canWrite} canModerate={canModerate} inThread />
                <div className="px-5 pt-2 text-xs font-medium text-subtle">{replies.length ? replyLabel(replies.length) : tr('thread.noReplies')}</div>
              </div>
            }
          />
          <div className="shrink-0 px-3 pb-3 md:px-4">
            <TypingLine entries={typing} lookup={lookup} waiting={batching} />
            <Composer
              channelId={channelId}
              threadId={rootId}
              placeholder={tr('thread.placeholder')}
              disabled={!canWrite}
              onSubmit={send}
              autoFocus={typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)').matches}
              compact
            />
            {canWrite && alsoSendLabel && (
              <label htmlFor={alsoSendId} className="mt-1.5 flex cursor-pointer items-center gap-2 px-1 text-xs text-muted select-none">
                <input id={alsoSendId} type="checkbox" className="size-3.5 accent-accent" checked={alsoSend} onChange={(e) => setAlsoSend(e.target.checked)} />
                {alsoSendLabel}
              </label>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
