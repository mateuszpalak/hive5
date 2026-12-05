import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CornerDownRight, Gauge, ListChecks, MessageSquareReply, MoreHorizontal, PauseCircle, SmilePlus } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { DeviceWaitNotice, HandoffButton, markdownToPlain, ModuleSlot, systemMessageBody, useServerCapability, useSession } from '@/shell';
import { ChatProfileLink } from './ProfileLink';
import { Avatar, Button, cn, Menu, toast } from '@/ui';
import { fullDateLabel, replyLabel, timeLabel, type NameLookup } from '../format';
import { fromMarkup } from '../mentions';
import { AttachmentList } from '../attachments/AttachmentList';
import { FeedbackButtons, FeedbackPanel, isRateableAgentReply, MyRatingMark, useMyRating, useRateAgentReply } from './AgentFeedback';
import { ChoiceCard } from './ChoiceCard';
import { cardChoices } from '../choices';
import { useAgentActivity } from '../store';
import type { ChatMessage, Directory } from '../types';
import { Composer } from './Composer';
import { GuestBadge, GuestNote, isGuestReply } from './GuestNote';
import { SteerMark, steerMark } from './SteerMark';
import { MessageBody } from './MessageBody';
import { RoutedNote } from './RoutedNote';
import { chatComponentMessages } from './messages';
import { MessageActionsSheet } from './MessageActionsSheet';
import { messageMenuItems, type MessageMenuActions } from './message-menu';
import { useLongPress } from './long-press';
import { measureToolsPlacement, type ToolsPlacement } from './tools-placement';

const { t: tr } = chatComponentMessages;

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '✅'];
export const EMOJIS = ['👍', '👎', '❤️', '😂', '😮', '😢', '🎉', '🔥', '👀', '✅', '❌', '🙏', '🚀', '💯', '🤔', '👏', '😅', '🙌', '⚠️', '🐛', '💡', '📌', '⏳', '🤖'];

export interface MessageActions {
  onReply?: (m: ChatMessage) => void;
  onReact: (m: ChatMessage, emoji: string) => void;
  onEdit: (m: ChatMessage, body: string) => Promise<void>;
  onDelete: (m: ChatMessage) => void;
  onCreateTask: (m: ChatMessage) => void;
  onSaveKnowledge: (m: ChatMessage) => void;
  onCopyLink: (m: ChatMessage) => void;
  /** v3: "Remind me later" */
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
  /** inside the thread panel (no "reply" summary) */
  inThread?: boolean;
  /** reply also sent to the channel: the start of its thread when that is not right above */
  threadRootPreview?: string | null;
  /** W5: a sample in the appearance preview: no actions, no module cards, no requests */
  preview?: boolean;
}

function EmojiPicker({ onPick, onClose }: { onPick: (e: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={tr('message.pickReaction')}
      className="absolute top-full right-0 z-30 mt-1 grid w-64 animate-pop-in grid-cols-8 gap-0.5 rounded-xl border border-border bg-surface p-1.5 shadow-pop"
    >
      {EMOJIS.map((e) => (
        <button
          key={e}
          type="button"
          onClick={() => {
            onPick(e);
            onClose();
          }}
          className="grid size-7 place-items-center rounded-md text-lg hover:bg-surface-2"
        >
          {e}
        </button>
      ))}
    </div>
  );
}

/**
 * `withTool: false`: the work block under the reply already shows the current step (idea W1).
 * D70: a shimmering status word ("Working…" before the first word, "Drafting…" while the text
 * streams), with the agent's small bee when the row has no avatar of its own (`avatar`).
 */
function StreamingIndicator({
  messageId,
  withTool = true,
  paused = false,
  restart = false,
  planWaiting = false,
  drafting = false,
  avatar,
  className,
}: {
  messageId: Id;
  withTool?: boolean;
  paused?: boolean;
  restart?: boolean;
  planWaiting?: boolean;
  drafting?: boolean;
  avatar?: ReactNode;
  className?: string;
}) {
  const tool = useAgentActivity(messageId);
  const activity = withTool ? tool : null;
  // PLQ-433: a plan-first run waits for its plan to be approved (plan card under the reply)
  if (planWaiting) {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-sm text-muted', className)}>
        <ListChecks className="size-4 text-waiting-ink" aria-hidden />
        {tr('message.planWaiting')}
      </span>
    );
  }
  // F7: the run stopped at 95 % of the payer's limit and waits for a decision (card under the reply)
  if (paused) {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-sm text-muted', className)}>
        <PauseCircle className="size-4 text-waiting-ink" aria-hidden />
        {restart ? tr('message.restartPaused') : tr('message.limitPaused')}
      </span>
    );
  }
  return (
    <span className={cn('inline-flex max-w-full min-w-0 items-center gap-2 text-sm', className)} data-testid="agent-working">
      {avatar}
      <span className="text-shimmer min-w-0 truncate font-medium">{activity ? tr('message.usingTool', { tool: activity }) : drafting ? tr('message.drafting') : tr('message.working')}</span>
    </span>
  );
}

/** PLQ-414: whose Claude limit an agent message used (the payer, or the executor of a handoff answer) */
export function messagePayerId(m: Pick<ChatMessage, 'author' | 'metadata'>): Id | null {
  if (m.author.kind !== 'agent') return null;
  const md = m.metadata ?? {};
  for (const key of ['payerId', 'executorId'] as const) {
    const v = md[key];
    if (typeof v === 'string' && v) return v;
  }
  return null;
}

function PayerLabel({ payerId, lookup, me }: { payerId: Id; lookup: NameLookup; me: Id }) {
  const who = lookup.userName(payerId);
  return (
    <span className="min-w-0 truncate text-xs text-subtle" title={tr('message.payerTitle')}>
      {payerId === me ? tr('message.payerMine') : tr('message.payerOther', { name: who })}
    </span>
  );
}

/**
 * PLQ-414: the agent did not run: the caller has no Claude account, no limit left or (D60) no device
 * that could run it. There is no
 * fallback to another account: the caller may hand the turn to someone with free limits.
 */
function PayerBlocked({ m, payerId, lookup, me }: { m: ChatMessage; payerId: Id | null; lookup: NameLookup; me: Id }) {
  const reason = m.metadata?.['payerBlocked'];
  const runId = m.metadata?.['runId'];
  if ((reason !== 'limit' && reason !== 'no_account' && reason !== 'no_runner') || typeof runId !== 'string') return null;
  const mine = payerId === me;
  const handoff = mine ? (
    <HandoffButton size="sm" variant="outline" target={{ kind: 'run', id: runId, title: tr('message.handoffTitle', { name: lookup.actorName(m.author) }) }} agentId={m.author.id ?? null} />
  ) : null;
  // PLQ-577 (D60, a1): agents run only on the devices of the person who pays; the same "no device"
  // notice as the run page, workflow steps and automations
  if (reason === 'no_runner')
    return (
      <DeviceWaitNotice state="blocked" compact noDevice={mine} actions={handoff} className="mt-1.5 max-w-2xl" data-testid="chat-no-device">
        {mine ? tr('message.noRunnerMine') : tr('message.noRunnerOther', { name: payerId ? lookup.userName(payerId) : tr('message.unknownPerson') })}
      </DeviceWaitNotice>
    );
  const what = reason === 'limit' ? tr('message.limitExhausted') : tr('message.noAccount');
  const text = mine ? tr('message.blockedMine', { what }) : tr('message.blockedOther', { name: payerId ? lookup.userName(payerId) : tr('message.unknownPerson'), what });
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
      <Gauge className="size-4 shrink-0 text-warning" aria-hidden />
      <span className="min-w-0 flex-1 text-fg">{text}</span>
      {handoff}
    </div>
  );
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
  // touch screens: reactions and actions in a sheet instead of the hover toolbar
  const [sheet, setSheet] = useState(false);
  const mine = m.author.kind === 'user' && m.author.id === user.id;
  const streaming = m.metadata?.['streaming'] === true;
  // F7: the run behind this reply is paused at 95 % of the payer's limit
  const limitPaused = streaming && m.metadata?.['limitPaused'] === true;
  // PLQ-436: … or a restart interrupted it
  const restartPaused = limitPaused && m.metadata?.['pauseReason'] === 'restart';
  // PLQ-433: a plan-first run waits for its plan to be approved (the card is under the reply)
  const planWaiting = streaming && !limitPaused && m.metadata?.['planWaiting'] === true;
  const system = m.author.kind === 'system';
  const name = lookup.actorName(m.author);
  const authorAgent = m.author.kind === 'agent' ? directory?.agents.find((a) => a.id === m.author.id) : undefined;
  const payerId = messagePayerId(m);
  const guest = isGuestReply(m);
  const steer = steerMark(m);
  // private 👍 / 👎 on agent replies (AgentFeedback.tsx); never a public 👎 count
  // PLQ-421: no 👍/👎 on a server that cannot store them
  const feedbackSupported = useServerCapability('agent-learning') !== false;
  const rateable = !preview && feedbackSupported && isRateableAgentReply(m);
  const rating = useMyRating(m.channelId, m.id, rateable);
  const rate = useRateAgentReply(m);
  const [improve, setImprove] = useState(false);
  const rateUp = () => {
    setImprove(false);
    rate.mutate({ rating: rating === 'up' ? null : 'up' });
  };
  const rateDown = () => {
    if (rating === 'down' && !improve) {
      rate.mutate({ rating: null });
      return;
    }
    if (rating !== 'down') rate.mutate({ rating: 'down' });
    setImprove(true);
  };
  const react = (emoji: string) => (rateable && emoji === '👎' ? rateDown() : actions.onReact(m, emoji));
  const reactions = rateable ? m.reactions.filter((r) => r.emoji !== '👎') : m.reactions;
  const runId = typeof m.metadata?.['runId'] === 'string' ? (m.metadata['runId'] as Id) : null;
  // an agent's question with lettered options (hive tool `ask_choices`) or a decision request; the body is its text fallback
  const choices = cardChoices(m);
  const hasActions = !m.deletedAt && m.author.kind !== 'system' && !editing && !m.pending && !preview;
  const longPress = useLongPress(() => setSheet(true), hasActions);
  const avatarSrc = m.author.kind === 'user' ? (directory?.users.find((u) => u.id === m.author.id)?.avatarUrl ?? null) : (authorAgent?.avatar ?? null);
  // where the hover toolbar floats around the bubble (tools-placement.ts), measured as it is revealed
  const toolsRef = useRef<HTMLDivElement>(null);
  const [toolsAt, setToolsAt] = useState<{ placement: ToolsPlacement; offset: number }>({ placement: 'beside', offset: 6 });
  const placeTools = () => {
    const el = toolsRef.current;
    const next = el?.parentElement?.getAttribute('data-chat-part') === 'bubble' ? measureToolsPlacement(el) : null;
    if (next) setToolsAt((prev) => (prev.placement === next.placement && prev.offset === next.offset ? prev : next));
  };
  // a highlighted message (a permalink) shows its toolbar without a hover
  useLayoutEffect(() => {
    if (highlighted) placeTools();
  }, [highlighted]);
  // D70: the reply being written is the agent in focus, so its bee moves (DESIGN.md "The living mascot")
  const mood = m.author.kind === 'agent' && streaming ? (limitPaused || planWaiting ? 'waiting' : m.body ? 'typing' : 'working') : undefined;

  if (m.deletedAt) {
    return (
      <div className="px-4 py-1 md:px-5" data-chat-row="" data-deleted="" {...(mine ? { 'data-mine': '' } : {})}>
        <div className="flex items-center gap-3 pl-12 text-sm text-subtle italic">{tr('message.deleted')}</div>
        {!inThread && m.replyCount > 0 && actions.onReply && <ThreadSummary m={m} onOpen={() => actions.onReply?.(m)} />}
      </div>
    );
  }

  if (system) {
    return (
      <div className={cn('group px-4 py-1 md:px-5', highlighted && 'bg-accent-soft/60 dark:bg-accent/10')} data-message-id={m.id} data-chat-row="" data-system="">
        <div className="flex items-start gap-3 pl-1 text-sm text-muted">
          <span className="w-9 shrink-0 text-right text-[11px] leading-6 text-subtle" title={fullDateLabel(m.createdAt)}>
            {timeLabel(m.createdAt)}
          </span>
          <div className="min-w-0 flex-1" data-chat-part="content">
            <MessageBody body={systemMessageBody(m)} className="text-sm text-muted" />
            {!preview && <MessageCards m={m} />}
          </div>
        </div>
      </div>
    );
  }

  const copyText = () => {
    void navigator.clipboard
      ?.writeText(fromMarkup(m.body).text)
      .then(() => toast.success(tr('message.textCopied')))
      .catch(() => toast.error(tr('message.textCopyFailed')));
  };
  const menuActions: MessageMenuActions = {
    ...(m.body ? { copyText } : {}),
    ...(actions.onReply && !inThread ? { replyInThread: () => actions.onReply!(m) } : {}),
    ...(actions.onRemind ? { remind: () => actions.onRemind!(m) } : {}),
    createTask: () => actions.onCreateTask(m),
    saveKnowledge: () => actions.onSaveKnowledge(m),
    copyLink: () => actions.onCopyLink(m),
    ...(streaming && canWrite ? { stopReply: () => actions.onCancelAgent(m) } : {}),
    ...(mine && !m.pending ? { edit: () => setEditing(true) } : {}),
    ...((mine || canModerate) && !m.pending ? { delete: () => actions.onDelete(m) } : {}),
  };
  // the hover toolbar has its own "Reply in thread"; the touch sheet has no toolbar, so it holds everything
  const menu = messageMenuItems(menuActions, 'menu');
  const sheetItems = messageMenuItems(menuActions, 'sheet');
  const myReactions = reactions.filter((r) => r.userIds.includes(user.id)).map((r) => r.emoji);

  // hover / focus on mouse devices; touch screens use the long-press sheet instead
  const tools =
    !editing && !m.pending && !preview ? (
      <div
        ref={toolsRef}
        data-chat-part="tools"
        data-placement={toolsAt.placement}
        style={{ '--chat-tools-offset': `${toolsAt.offset}px` } as CSSProperties}
        className={cn(
          // D70: a small floating toolbar; on a bubble it floats beside it, away from the name, or over its far
          // corner (data-placement, appearance.css), so it never covers the name, the time or the text; between
          // wide neighbours it sits inside its own bubble. The classes below are the flat layout's corner toolbar.
          'absolute -top-[1.375rem] -right-2 z-10 flex items-center gap-0.5 rounded-xl border border-border bg-surface p-0.5 shadow-lifted transition-opacity duration-150',
          // touch screens have no hover: the toolbar would sit on the text, so they use the sheet below
          'opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:hidden',
          (picker || highlighted || improve) && 'opacity-100',
        )}
      >
        {rateable && <FeedbackButtons rating={rating} onUp={rateUp} onDown={rateDown} />}
        {canWrite &&
          (rateable ? QUICK_REACTIONS.slice(1, 3) : QUICK_REACTIONS.slice(0, 3)).map((e) => (
            <button
              key={e}
              type="button"
              className="hidden size-control-sm place-items-center rounded-md text-sm hover:bg-hover sm:grid"
              onClick={() => react(e)}
              aria-label={tr('message.reaction', { emoji: e })}
            >
              {e}
            </button>
          ))}
        {canWrite && (
          <div className="relative">
            <Button variant="ghost" size="icon-sm" aria-label={tr('message.addReaction')} title={tr('message.addReaction')} onClick={() => setPicker((p) => !p)}>
              <SmilePlus className="size-4" />
            </Button>
            {picker && <EmojiPicker onPick={react} onClose={() => setPicker(false)} />}
          </div>
        )}
        {actions.onReply && !inThread && (
          <Button variant="ghost" size="icon-sm" aria-label={tr('message.replyInThread')} title={tr('message.replyInThread')} onClick={() => actions.onReply?.(m)}>
            <MessageSquareReply className="size-4" />
          </Button>
        )}
        <Menu
          align="end"
          items={menu}
          trigger={(p) => (
            <Button {...p} variant="ghost" size="icon-sm" aria-label={tr('message.more')} title={tr('message.moreTitle')}>
              <MoreHorizontal className="size-4" />
            </Button>
          )}
        />
      </div>
    ) : null;
  // the actions sit on the bubble; a message without one (a choice card, files only, a reply still starting) carries them on its content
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
        // a long press opens the actions sheet, not the text selection callout (the sheet has "Copy text")
        hasActions && 'pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]',
        sheet && 'bg-hover',
        compact ? 'py-0.5' : 'pt-2 pb-0.5',
        highlighted && 'bg-accent-soft/60 hover:bg-accent-soft/60 dark:bg-accent/10',
        m.pending && 'opacity-60',
      )}
    >
      <div className="flex gap-3" data-chat-part="layout">
        <div className="w-9 shrink-0" data-chat-part="avatar">
          {compact ? (
            <span className="block pt-1 text-right text-[10px] text-subtle opacity-0 group-hover:opacity-100" title={fullDateLabel(m.createdAt)}>
              {timeLabel(m.createdAt)}
            </span>
          ) : (
            <ChatProfileLink
              target={{ kind: m.author.kind === 'agent' ? 'agent' : 'user', id: m.author.id! }}
              name={name}
              pointerOnly
              className="block rounded-[inherit] transition-[filter] hover:brightness-95"
            >
              <Avatar name={name} src={avatarSrc} slug={authorAgent?.slug ?? null} kind={m.author.kind === 'agent' ? 'agent' : 'user'} size="md" {...(mood ? { mood } : {})} />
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
          {!compact && (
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
              {payerId && !m.metadata?.['payerBlocked'] && <PayerLabel payerId={payerId} lookup={lookup} me={user.id} />}
            </div>
          )}
          {editing ? (
            <div className="py-1">
              <Composer
                channelId={m.channelId}
                threadId={m.threadId}
                initial={fromMarkup(m.body)}
                autoFocus
                compact
                onCancel={() => setEditing(false)}
                onSubmit={async (body) => {
                  await actions.onEdit(m, body);
                  setEditing(false);
                }}
              />
            </div>
          ) : (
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
                <StreamingIndicator
                  className="px-1 pt-0.5"
                  messageId={m.id}
                  withTool={!runId}
                  paused={limitPaused}
                  restart={restartPaused}
                  planWaiting={planWaiting}
                  avatar={compact && m.author.kind === 'agent' ? <Avatar name={name} src={avatarSrc} slug={authorAgent?.slug ?? null} kind="agent" size="xs" /> : undefined}
                />
              ) : null}
              {streaming && m.body && (
                <div className="mt-1 px-1">
                  <StreamingIndicator messageId={m.id} withTool={!runId} paused={limitPaused} restart={restartPaused} planWaiting={planWaiting} drafting />
                </div>
              )}
              {m.attachments.length > 0 && <AttachmentList attachments={m.attachments} />}
              {!preview && <RoutedNote m={m} />}
              {!preview && m.author.kind === 'agent' && m.author.id && (
                <ModuleSlot name="chat.agent-reply" props={{ messageId: m.id, channelId: m.channelId, agentId: m.author.id, runId, streaming }} />
              )}
              {!preview && m.author.kind === 'agent' && <MessageCards m={m} />}
              {!streaming && <PayerBlocked m={m} payerId={payerId} lookup={lookup} me={user.id} />}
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
          )}
          {improve && rateable && <FeedbackPanel m={m} agentName={name} onClose={() => setImprove(false)} />}
          {reactions.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1 px-0.5 pointer-coarse:gap-1.5">
              {reactions.map((r) => {
                const reacted = r.userIds.includes(user.id);
                const who = r.userIds.map((id) => lookup.userName(id)).join(', ');
                return (
                  <button
                    key={r.emoji}
                    type="button"
                    disabled={!canWrite}
                    title={who}
                    onClick={() => actions.onReact(m, r.emoji)}
                    className={cn(
                      // 24 px pills; on touch screens an invisible 40 px hit area around each
                      'relative inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs tabular-nums transition-colors',
                      'pointer-coarse:after:absolute pointer-coarse:after:-inset-x-0.5 pointer-coarse:after:-inset-y-2 pointer-coarse:after:content-[""]',
                      reacted ? 'border-accent/60 bg-accent-soft text-fg dark:bg-accent/15' : 'border-border-faint bg-hover text-muted hover:border-border hover:text-fg',
                    )}
                  >
                    <span>{r.emoji}</span>
                    <span className="font-medium">{r.userIds.length}</span>
                  </button>
                );
              })}
            </div>
          )}
          {!inThread && m.replyCount > 0 && actions.onReply && <ThreadSummary m={m} onOpen={() => actions.onReply?.(m)} />}
        </div>
      </div>

      {hasActions && (
        // screen readers and keyboards on touch screens: shown only while focused, so it never covers the text
        <div className="absolute top-1 right-3 hidden pointer-coarse:block">
          <div className="sr-only focus-within:not-sr-only">
            <Button variant="outline" size="icon-sm" className="bg-surface shadow-sm" aria-haspopup="dialog" aria-expanded={sheet} aria-label={tr('message.actions')} onClick={() => setSheet(true)}>
              <MoreHorizontal className="size-4" />
            </Button>
          </div>
        </div>
      )}
      {hasActions && (
        <MessageActionsSheet
          open={sheet}
          onClose={() => setSheet(false)}
          summary={m.body ? `${name}: ${markdownToPlain(m.body).slice(0, 140)}` : name}
          quickReactions={canWrite ? QUICK_REACTIONS.filter((e) => !(rateable && e === '👍')) : []}
          allReactions={EMOJIS}
          mine={myReactions}
          onReact={react}
          lead={
            rateable ? (
              <FeedbackButtons
                rating={rating}
                onUp={() => {
                  setSheet(false);
                  rateUp();
                }}
                onDown={() => {
                  setSheet(false);
                  rateDown();
                }}
              />
            ) : undefined
          }
          items={sheetItems}
        />
      )}
    </div>
  );
});

/** Cards other modules put under a message (agent approvals, workflow gates; `chat.message.after`). */
function MessageCards({ m }: { m: ChatMessage }) {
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

function ThreadSummary({ m, onOpen }: { m: ChatMessage; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="mt-1 inline-flex items-center gap-2 rounded-md px-1 py-0.5 text-sm font-medium text-accent-hover hover:bg-accent-soft dark:text-accent">
      <MessageSquareReply className="size-3.5" />
      {replyLabel(m.replyCount)}
      {m.lastReplyAt && <span className="font-normal text-subtle">{tr('thread.lastReply', { time: timeLabel(m.lastReplyAt) })}</span>}
    </button>
  );
}
