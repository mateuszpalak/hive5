import type { Id } from '@hive/contracts';
import { systemMessageBody } from '@/shell';
import { cn } from '@/ui';
import { fullDateLabel, timeLabel } from '../../format';
import type { ChatMessage } from '../../types';
import { MessageBody } from '../MessageBody';
import { chatComponentMessages } from '../messages';
import { MessageCards, ThreadSummary } from './MessageExtras';

const { t: tr } = chatComponentMessages;

export function DeletedRow({ m, mine, onOpenThread }: { m: ChatMessage; mine: boolean; onOpenThread: (() => void) | null }) {
  return (
    <div className="px-4 py-1 md:px-5" data-chat-row="" data-deleted="" {...(mine ? { 'data-mine': '' } : {})}>
      <div className="flex items-center gap-3 pl-12 text-sm text-subtle italic">{tr('message.deleted')}</div>
      {onOpenThread && <ThreadSummary m={m} onOpen={onOpenThread} />}
    </div>
  );
}

export function SystemRow({ m, me, highlighted, preview }: { m: ChatMessage; me: Id; highlighted: boolean | undefined; preview: boolean }) {
  return (
    <div className={cn('group px-4 py-1 md:px-5', highlighted && 'bg-accent-soft/60 dark:bg-accent/10')} data-message-id={m.id} data-chat-row="" data-system="">
      <div className="flex gap-3 text-muted" data-chat-part="layout">
        <div className="relative w-[1.625rem] shrink-0">
          <time className="absolute top-0.5 right-0 text-2xs whitespace-nowrap text-subtle tabular-nums" dateTime={m.createdAt} title={fullDateLabel(m.createdAt)}>
            {timeLabel(m.createdAt)}
          </time>
        </div>
        <div className="min-w-0 flex-1" data-chat-part="content">
          <MessageBody body={systemMessageBody(m, me)} className="text-small text-muted" />
          {!preview && <MessageCards m={m} />}
        </div>
      </div>
    </div>
  );
}
