import type { ReactNode } from 'react';
import type { Id, MessageChoices } from '@hive/contracts';
import { ModuleSlot } from '@/shell';
import { fullDateLabel, timeLabel, type NameLookup } from '../../format';
import { fromMarkup } from '../../mentions';
import { AttachmentList } from '../../attachments/AttachmentList';
import type { ChatMessage } from '../../types';
import { ChoiceCard } from '../ChoiceCard';
import { Composer } from '../Composer';
import { GuestNote } from '../GuestNote';
import { MessageBody } from '../MessageBody';
import { SteerMark, type SteerMarkData } from '../SteerMark';
import { chatComponentMessages } from '../messages';
import type { MessageActions } from '../MessageItem';
import { MessageCards } from './MessageExtras';
import type { MessageFlags } from './message-flags';
import { PayerBlocked } from './payer';
import { StreamingIndicator } from './StreamingIndicator';

const { t: tr } = chatComponentMessages;

export interface MessageMainProps {
  m: ChatMessage;
  compact: boolean;
  flags: MessageFlags;
  choices: MessageChoices | null;
  tools: ReactNode;
  agentAvatar: ReactNode;
  lookup: NameLookup;
  canWrite: boolean;
  preview: boolean;
  payerId: Id | null;
  me: Id;
  guest: boolean;
  steer: SteerMarkData | null;
  inThread: boolean | undefined;
  actions: MessageActions;
}

export function MessageMain({ m, compact, flags, choices, tools, agentAvatar, lookup, canWrite, preview, payerId, me, guest, steer, inThread, actions }: MessageMainProps) {
  const { streaming, limitPaused, restartPaused, planWaiting, runId } = flags;
  return (
    <>
      {choices ? (
        <ChoiceCard message={m} choices={choices} lookup={lookup} canWrite={canWrite} />
      ) : m.body ? (
        <div className="relative" data-chat-part="bubble">
          <MessageBody body={m.body} className="chat-msg-text" />
          {streaming && !limitPaused && !planWaiting && <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-accent align-baseline" aria-hidden />}
          {compact && (
            <time
              data-chat-part="hover-time"
              dateTime={m.createdAt}
              title={fullDateLabel(m.createdAt)}
              className="absolute top-1/2 right-full mr-2 -translate-y-1/2 text-[10px] whitespace-nowrap text-subtle opacity-0 transition-opacity group-hover:opacity-100"
            >
              {timeLabel(m.createdAt)}
            </time>
          )}
          {tools}
        </div>
      ) : streaming ? (
        <StreamingIndicator className="px-1 pt-0.5" messageId={m.id} withTool={!runId} paused={limitPaused} restart={restartPaused} planWaiting={planWaiting} avatar={agentAvatar} />
      ) : null}
      {streaming && m.body && (
        <div className="mt-1 px-1">
          <StreamingIndicator messageId={m.id} withTool={!runId} paused={limitPaused} restart={restartPaused} planWaiting={planWaiting} drafting />
        </div>
      )}
      {m.attachments.length > 0 && <AttachmentList attachments={m.attachments} />}
      {!preview && m.author.kind === 'agent' && m.author.id && <ModuleSlot name="chat.agent-reply" props={{ messageId: m.id, channelId: m.channelId, agentId: m.author.id, runId, streaming }} />}
      {!preview && m.author.kind === 'agent' && <MessageCards m={m} />}
      {!streaming && <PayerBlocked m={m} payerId={payerId} lookup={lookup} me={me} />}
      {guest && !streaming && <GuestNote m={m} lookup={lookup} />}
      {steer && <SteerMark mark={steer} lookup={lookup} />}
      {m.editedAt && <span className="text-[11px] text-subtle">{tr('message.edited')}</span>}
      {m.alsoSentToChannel && inThread && <span className="ml-1 text-[11px] text-subtle">{tr('message.alsoSent')}</span>}
      {m.failed && (
        <div className="text-xs text-danger">
          {tr('message.notSent')}{' '}
          {actions.onRetry && (
            <button type="button" className="font-medium underline" onClick={() => actions.onRetry?.(m)}>
              {tr('retry')}
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function MessageEditor({ m, onDone, onEdit }: { m: ChatMessage; onDone: () => void; onEdit: MessageActions['onEdit'] }) {
  return (
    <div className="py-1">
      <Composer
        channelId={m.channelId}
        threadId={m.threadId}
        initial={fromMarkup(m.body)}
        autoFocus
        compact
        onCancel={onDone}
        onSubmit={async (body) => {
          await onEdit(m, body);
          onDone();
        }}
      />
    </div>
  );
}
