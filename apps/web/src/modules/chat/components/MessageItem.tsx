import { memo, useState } from 'react';
import { CornerDownRight } from 'lucide-react';
import { markdownToPlain, useSession } from '@/shell';
import { ChatProfileLink } from './ProfileLink';
import { Avatar, cn, toast } from '@/ui';
import { fullDateLabel, timeLabel, type NameLookup } from '../format';
import { fromMarkup } from '../mentions';
import { FeedbackPanel } from './AgentFeedback';
import { cardChoices } from '../choices';
import type { ChatMessage, Directory } from '../types';
import { isGuestReply } from './GuestNote';
import { steerMark } from './SteerMark';
import { chatComponentMessages } from './messages';
import { messageMenuItems, type MessageMenuActions } from './message-menu';
import { useLongPress } from './long-press';
import { MessageHeader } from './message/MessageHeader';
import { MessageEditor, MessageMain } from './message/MessageMain';
import { MessageReactions } from './message/MessageReactions';
import { MessageTools } from './message/MessageTools';
import { ThreadSummary } from './message/MessageExtras';
import { DeletedRow, SystemRow } from './message/SimpleRows';
import { TouchActions } from './message/TouchActions';
import { messageFlags } from './message/message-flags';
import { messagePayerId } from './message/payer';
import { useMessageRating } from './message/use-message-rating';
import { useToolsPlacement } from './message/use-tools-placement';

export { EMOJIS, QUICK_REACTIONS } from './message/reactions';
export { messagePayerId } from './message/payer';

const { t: tr } = chatComponentMessages;

export interface MessageActions {
  onReply?: (m: ChatMessage) => void;
  onReact: (m: ChatMessage, emoji: string) => void;
  onEdit: (m: ChatMessage, body: string) => Promise<void>;
  onDelete: (m: ChatMessage) => void;
  onCreateTask: (m: ChatMessage) => void;
  onSaveKnowledge: (m: ChatMessage) => void;
  onCopyLink: (m: ChatMessage) => void;
  onRemind?: (m: ChatMessage) => void;
  onCancelAgent: (m: ChatMessage) => void;
  onRetry?: (m: ChatMessage) => void;
}

export interface MessageItemProps {
  message: ChatMessage;
  compact: boolean;
  lookup: NameLookup;
  directory: Directory | undefined;
  actions: MessageActions;
  canWrite: boolean;
  canModerate: boolean;
  highlighted?: boolean;
  inThread?: boolean;
  threadRootPreview?: string | null;
  preview?: boolean;
}

function menuActionsFor(
  m: ChatMessage,
  a: MessageActions,
  o: { inThread: boolean | undefined; streaming: boolean; canWrite: boolean; mine: boolean; canModerate: boolean; edit: () => void },
): MessageMenuActions {
  const copyText = () => {
    void navigator.clipboard
      ?.writeText(fromMarkup(m.body).text)
      .then(() => toast.success(tr('message.textCopied')))
      .catch(() => toast.error(tr('message.textCopyFailed')));
  };
  return {
    ...(m.body ? { copyText } : {}),
    ...(a.onReply && !o.inThread ? { replyInThread: () => a.onReply!(m) } : {}),
    ...(a.onRemind ? { remind: () => a.onRemind!(m) } : {}),
    createTask: () => a.onCreateTask(m),
    saveKnowledge: () => a.onSaveKnowledge(m),
    copyLink: () => a.onCopyLink(m),
    ...(o.streaming && o.canWrite ? { stopReply: () => a.onCancelAgent(m) } : {}),
    ...(o.mine && !m.pending ? { edit: o.edit } : {}),
    ...((o.mine || o.canModerate) && !m.pending ? { delete: () => a.onDelete(m) } : {}),
  };
}

export const MessageItem = memo(function MessageItem({
  message: m,
  compact,
  lookup,
  directory,
  actions,
  canWrite,
  canModerate,
  highlighted,
  inThread,
  threadRootPreview = null,
  preview = false,
}: MessageItemProps) {
  const { user } = useSession();
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState(false);
  const [sheet, setSheet] = useState(false);
  const mine = m.author.kind === 'user' && m.author.id === user.id;
  const flags = messageFlags(m);
  const { streaming } = flags;
  const name = lookup.actorName(m.author);
  const authorAgent = m.author.kind === 'agent' ? directory?.agents.find((a) => a.id === m.author.id) : undefined;
  const payerId = messagePayerId(m);
  const guest = isGuestReply(m);
  const steer = steerMark(m);
  const rating = useMessageRating(m, preview);
  const { rateable } = rating;
  const react = (emoji: string) => (rateable && emoji === '👎' ? rating.rateDown() : actions.onReact(m, emoji));
  const reactions = rateable ? m.reactions.filter((r) => r.emoji !== '👎') : m.reactions;
  const choices = cardChoices(m);
  const hasActions = !m.deletedAt && m.author.kind !== 'system' && !editing && !m.pending && !preview;
  const longPress = useLongPress(() => setSheet(true), hasActions);
  const avatarSrc = m.author.kind === 'user' ? (directory?.users.find((u) => u.id === m.author.id)?.avatarUrl ?? null) : (authorAgent?.avatar ?? null);
  const { toolsRef, toolsAt, placeTools } = useToolsPlacement(highlighted);
  const mood = m.author.kind === 'agent' && streaming ? (flags.limitPaused || flags.planWaiting ? 'waiting' : m.body ? 'typing' : 'working') : undefined;
  const openThread = !inThread && m.replyCount > 0 && actions.onReply ? () => actions.onReply?.(m) : null;

  if (m.deletedAt) return <DeletedRow m={m} mine={mine} onOpenThread={openThread} />;
  if (m.author.kind === 'system') return <SystemRow m={m} me={user.id} highlighted={highlighted} preview={preview} />;

  const menuActions = menuActionsFor(m, actions, { inThread, streaming, canWrite, mine, canModerate, edit: () => setEditing(true) });
  const tools =
    !editing && !m.pending && !preview ? (
      <MessageTools
        toolsRef={toolsRef}
        toolsAt={toolsAt}
        picker={picker}
        setPicker={setPicker}
        highlighted={highlighted}
        rating={rating}
        canWrite={canWrite}
        react={react}
        onReply={actions.onReply && !inThread ? () => actions.onReply?.(m) : null}
        menu={messageMenuItems(menuActions, 'menu')}
      />
    ) : null;
  const toolsOnBubble = !choices && !!m.body;

  return (
    <div
      data-message-id={m.id}
      data-chat-row=""
      {...(mine ? { 'data-mine': '' } : {})}
      {...(compact ? { 'data-grouped': '' } : {})}
      {...(highlighted ? { 'data-highlighted': '' } : {})}
      {...(editing ? { 'data-editing': '' } : {})}
      {...longPress}
      onPointerEnter={placeTools}
      onFocus={placeTools}
      className={cn(
        'group relative px-4 transition-colors hover:bg-hover md:px-5',
        hasActions && 'pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]',
        sheet && 'bg-hover',
        compact ? 'py-0.5' : 'pt-3 pb-0.5',
        highlighted && 'bg-accent-soft/60 hover:bg-accent-soft/60 dark:bg-accent/10',
        m.pending && 'opacity-60',
      )}
    >
      <div className="flex gap-3" data-chat-part="layout">
        <div className="relative w-[1.625rem] shrink-0" data-chat-part="avatar">
          {compact ? (
            <span className="absolute top-1 right-0 text-[10px] whitespace-nowrap text-subtle tabular-nums opacity-0 group-hover:opacity-100" title={fullDateLabel(m.createdAt)}>
              {timeLabel(m.createdAt)}
            </span>
          ) : (
            <ChatProfileLink
              target={{ kind: m.author.kind === 'agent' ? 'agent' : 'user', id: m.author.id! }}
              name={name}
              pointerOnly
              className="block rounded-[inherit] transition-[filter] hover:brightness-95"
            >
              <Avatar name={name} src={avatarSrc} slug={authorAgent?.slug ?? null} kind={m.author.kind === 'agent' ? 'agent' : 'user'} size="sm" {...(mood ? { mood } : {})} />
            </ChatProfileLink>
          )}
        </div>
        <div className="relative min-w-0 flex-1" data-chat-part="content">
          {!toolsOnBubble && tools}
          {m.alsoSentToChannel && m.threadId && !inThread && (
            <button type="button" onClick={() => actions.onReply?.(m)} title={tr('message.showThread')} className="mb-0.5 inline-flex max-w-full items-center gap-1 text-xs text-subtle hover:text-fg">
              <CornerDownRight className="size-3 shrink-0" />
              {threadRootPreview ? <span className="truncate">{tr('message.threadReplyTo', { preview: threadRootPreview })}</span> : tr('message.threadReply')}
            </button>
          )}
          {!compact && <MessageHeader m={m} name={name} guest={guest} rating={rating.rating} payerId={payerId} me={user.id} lookup={lookup} />}
          {editing ? (
            <MessageEditor m={m} onDone={() => setEditing(false)} onEdit={actions.onEdit} />
          ) : (
            <MessageMain
              m={m}
              compact={compact}
              flags={flags}
              choices={choices}
              tools={toolsOnBubble ? tools : null}
              agentAvatar={compact && m.author.kind === 'agent' ? <Avatar name={name} src={avatarSrc} slug={authorAgent?.slug ?? null} kind="agent" size="xs" /> : undefined}
              lookup={lookup}
              canWrite={canWrite}
              preview={preview}
              payerId={payerId}
              me={user.id}
              guest={guest}
              steer={steer}
              inThread={inThread}
              actions={actions}
            />
          )}
          {rating.improve && rateable && <FeedbackPanel m={m} agentName={name} onClose={() => rating.setImprove(false)} />}
          {reactions.length > 0 && <MessageReactions reactions={reactions} me={user.id} lookup={lookup} canWrite={canWrite} onReact={(emoji) => actions.onReact(m, emoji)} />}
          {openThread && <ThreadSummary m={m} onOpen={openThread} />}
        </div>
      </div>
      {hasActions && (
        <TouchActions
          sheet={sheet}
          setSheet={setSheet}
          summary={m.body ? `${name}: ${markdownToPlain(m.body).slice(0, 140)}` : name}
          canWrite={canWrite}
          rating={rating}
          myReactions={reactions.filter((r) => r.userIds.includes(user.id)).map((r) => r.emoji)}
          react={react}
          items={messageMenuItems(menuActions, 'sheet')}
        />
      )}
    </div>
  );
});
