import type { Id } from '@hive/contracts';
import { fullDateLabel, timeLabel, type NameLookup } from '../../format';
import type { ChatMessage } from '../../types';
import { MyRatingMark } from '../AgentFeedback';
import { GuestBadge } from '../GuestNote';
import { ChatProfileLink } from '../ProfileLink';
import { chatComponentMessages } from '../messages';
import { PayerLabel } from './payer';
import type { MessageRating } from './use-message-rating';

const { t: tr } = chatComponentMessages;

export function MessageHeader({
  m,
  name,
  guest,
  rating,
  payerId,
  me,
  lookup,
}: {
  m: ChatMessage;
  name: string;
  guest: boolean;
  rating: MessageRating['rating'];
  payerId: Id | null;
  me: Id;
  lookup: NameLookup;
}) {
  return (
    <div className="flex items-baseline gap-2" data-chat-part="header">
      <ChatProfileLink
        target={{ kind: m.author.kind === 'agent' ? 'agent' : 'user', id: m.author.id! }}
        name={name}
        labelled
        className="min-w-0 truncate text-[13px] font-semibold text-fg underline-offset-2 hover:underline"
      >
        {name}
      </ChatProfileLink>
      {m.author.kind === 'agent' && <span className="rounded-sm bg-hover px-1 text-[10px] leading-4 font-medium text-muted">{tr('message.agentBadge')}</span>}
      {guest && <GuestBadge />}
      <time className="shrink-0 text-xs text-subtle" dateTime={m.createdAt} title={fullDateLabel(m.createdAt)}>
        {timeLabel(m.createdAt)}
      </time>
      {rating && <MyRatingMark rating={rating} />}
      {payerId && payerId !== me && !m.metadata?.['payerBlocked'] && <PayerLabel payerId={payerId} lookup={lookup} />}
    </div>
  );
}
