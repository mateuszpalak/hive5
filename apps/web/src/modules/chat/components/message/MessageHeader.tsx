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
  const dot = (
    <span aria-hidden className="text-subtle">
      ·
    </span>
  );
  return (
    <div className="flex min-w-0 items-baseline gap-1.5 text-small text-muted" data-chat-part="header">
      <ChatProfileLink
        target={{ kind: m.author.kind === 'agent' ? 'agent' : 'user', id: m.author.id! }}
        name={name}
        labelled
        className="min-w-0 truncate font-medium text-ink underline-offset-2 hover:underline"
      >
        {name}
      </ChatProfileLink>
      {m.author.kind === 'agent' && <span className="sr-only">{tr('message.agentBadge')}</span>}
      {guest && <GuestBadge />}
      <span aria-hidden className="text-subtle" data-chat-part="name-sep">
        ·
      </span>
      <time className="shrink-0 tabular-nums" dateTime={m.createdAt} title={fullDateLabel(m.createdAt)}>
        {timeLabel(m.createdAt)}
      </time>
      {rating && <MyRatingMark rating={rating} />}
      {payerId && payerId !== me && !m.metadata?.['payerBlocked'] && (
        <>
          {dot}
          <PayerLabel payerId={payerId} lookup={lookup} />
        </>
      )}
    </div>
  );
}
