import { MessageSquareReply } from 'lucide-react';
import { ModuleSlot } from '@/shell';
import { replyLabel, timeLabel } from '../../format';
import type { ChatMessage } from '../../types';
import { chatComponentMessages } from '../messages';

const { t: tr } = chatComponentMessages;

export function MessageCards({ m }: { m: ChatMessage }) {
  return (
    <ModuleSlot
      name="chat.message.after"
      props={{
        messageId: m.id,
        channelId: m.channelId,
        threadId: m.threadId,
        author: { kind: m.author.kind, id: m.author.id ?? null },
        metadata: m.metadata ?? {},
        streaming: m.metadata?.['streaming'] === true,
      }}
    />
  );
}

export function ThreadSummary({ m, onOpen }: { m: ChatMessage; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="mt-1 inline-flex items-center gap-2 rounded-md px-1 py-0.5 text-sm font-medium text-accent-hover hover:bg-accent-soft dark:text-accent">
      <MessageSquareReply className="size-3.5" />
      {replyLabel(m.replyCount)}
      {m.lastReplyAt && <span className="font-normal text-subtle">{tr('thread.lastReply', { time: timeLabel(m.lastReplyAt) })}</span>}
    </button>
  );
}
