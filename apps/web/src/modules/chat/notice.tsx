import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { SendHorizontal } from 'lucide-react';
import type { Id, Message } from '@hive/contracts';
import { noticeIsland, useSession, useWsEvent, type DecisionSlotProps, type IslandNotice, type NoticeSlotProps, isLinkOnScreen } from '@/shell';
import { agentStatus, Avatar, Button, personStatus, StatusMark, toast } from '@/ui';
import { chatApi } from './api';
import { applyMessage } from './cache';
import { cardChoices, choiceLock } from './choices';
import { ChoiceCard } from './components/ChoiceCard';
import { useChannelSummary, useDirectory, useLookup } from './hooks';
import { parsePermalink, type ChatPermalink } from './permalink';
import { chatMessages } from './messages';

/**
 * Idea U4 — chat's part of the Notice Island: the author's face, a quick reply that posts into
 * the same conversation (its DM tab `?c=` and thread), and choice cards (#36) answered in place.
 */

function chatTarget(notice: IslandNotice): ChatPermalink | null {
  if (!notice.link || typeof window === 'undefined') return null;
  return parsePermalink(notice.link, window.location.origin);
}

/** `/chat/<channel>?c=…&thread=…&message=…` — the same shape the server puts in notifications */
export function chatMessageLink(m: Pick<Message, 'id' | 'channelId' | 'threadId' | 'conversationId'>): string {
  const q = new URLSearchParams();
  if (m.conversationId) q.set('c', m.conversationId);
  if (m.threadId) q.set('thread', m.threadId);
  q.set('message', m.id);
  return `/chat/${m.channelId}?${q.toString()}`;
}

function useNoticeMessage(messageId: Id | null) {
  return useQuery({
    queryKey: ['chat', 'notice-message', messageId ?? ''],
    queryFn: () => chatApi.message(messageId!),
    enabled: Boolean(messageId),
    staleTime: 15_000,
    retry: false,
  });
}

export function ChatNoticeAvatar({ notice }: NoticeSlotProps) {
  const target = chatTarget(notice);
  if (!target?.messageId) return null;
  return <AuthorAvatar messageId={target.messageId} />;
}

function AuthorAvatar({ messageId }: { messageId: Id }) {
  const { data: m } = useNoticeMessage(messageId);
  const { data: dir } = useDirectory();
  if (!m || m.author.kind === 'system') return null;
  const agent = m.author.kind === 'agent' ? dir?.agents.find((a) => a.id === m.author.id) : undefined;
  const person = m.author.kind === 'user' ? dir?.users.find((u) => u.id === m.author.id) : undefined;
  if (!agent && !person) return null;
  // F11: the person's status / the agent's `set_status` line rides on the face (emoji, full text in the tooltip)
  const status = agent ? agentStatus(agent) : personStatus(person);
  return (
    <span className="relative grid">
      <Avatar name={agent?.name ?? person?.name ?? ''} src={agent ? (agent.avatar ?? null) : (person?.avatarUrl ?? null)} slug={agent?.slug ?? null} kind={agent ? 'agent' : 'user'} size="sm" />
      <StatusMark status={status} className="absolute -right-1.5 -bottom-1 grid size-4 place-items-center rounded-full bg-sidebar text-[10px] ring-2 ring-sidebar" />
    </span>
  );
}

export function ChatNoticeActions({ notice, onResolved }: NoticeSlotProps) {
  const target = chatTarget(notice);
  if (!target) return null;
  return <ChatActions notice={notice} target={target} onResolved={onResolved} />;
}

function ChatActions({ notice, target, onResolved }: { notice: IslandNotice; target: ChatPermalink; onResolved: () => void }) {
  const { user } = useSession();
  const lookup = useLookup();
  const channel = useChannelSummary(target.channelId);
  const { data: m } = useNoticeMessage(target.messageId);
  const canWrite = channel ? channel.isMember && !channel.archivedAt : true;
  const choices = m ? cardChoices(m) : null;
  const openChoice = choices && choiceLock(choices, user.id, canWrite) === null ? choices : null;

  // a choice card waits for my answer: it is a decision now (no auto-dismiss)
  useEffect(() => {
    if (openChoice && !notice.sticky) noticeIsland.update(notice.key, { kind: 'choice', sticky: true });
  }, [openChoice, notice.key, notice.sticky]);

  if (m && openChoice) {
    return (
      <div data-notice-replaces-body>
        <ChoiceCard bare message={m} choices={openChoice} lookup={lookup} canWrite={canWrite} onAnswered={onResolved} />
      </div>
    );
  }
  // nobody to answer: a Hive5 system post (e.g. "Request to execute" mirrored into the DM)
  if (!canWrite || m?.author.kind === 'system') return null;
  const who = m ? lookup.actorName(m.author) : null;
  return <QuickReply target={target} who={who} onSent={onResolved} />;
}

/** One-line reply that grows; Enter sends, Shift+Enter breaks the line, Esc collapses the island. */
function QuickReply({ target, who, onSent }: { target: ChatPermalink; who: string | null; onSent: () => void }) {
  const qc = useQueryClient();
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const { t } = chatMessages.useT();
  const where = target.threadId ? t('notice.inThread') : target.conversationId ? t('notice.inTab') : t('notice.inConversation');

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [text]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const message = await chatApi.post(target.channelId, {
        body,
        ...(target.threadId ? { threadId: target.threadId } : {}),
        ...(target.conversationId ? { conversationId: target.conversationId } : {}),
      });
      applyMessage(qc, message);
      setText('');
      toast.success(who ? t('notice.sentTo', { name: who }) : t('notice.sent'));
      onSent();
    } catch (err) {
      toast.error(t('notice.sendFailed'), { description: (err as Error).message });
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <label htmlFor={id} className="sr-only">
        {who ? t('notice.replyTo', { name: who, where }) : t('notice.reply', { where })}
      </label>
      <textarea
        id={id}
        ref={ref}
        rows={1}
        value={text}
        maxLength={8000}
        readOnly={sending}
        aria-busy={sending}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder={who ? t('notice.replyPlaceholder', { where }) : t('notice.replyPlaceholderShort')}
        className="min-h-control-md min-w-0 flex-1 resize-none rounded-lg border border-border bg-surface px-3 py-2 text-sm leading-5 text-fg placeholder:text-subtle focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:opacity-60"
      />
      <Button type="submit" size="md" variant="primary" disabled={!text.trim()} loading={sending} icon={<SendHorizontal className="size-4" />} aria-label={t('notice.sendReply')}>
        {t('notice.send')}
      </Button>
    </form>
  );
}

/**
 * A choice card / decision request addressed to me lands in a conversation I'm not looking at: the
 * island asks for the answer. The server also sends it as an `approval` notification (the waiting
 * sound, PLQ-432); both use the key `chat:<message>`, so the island shows it once.
 */
export function ChoiceNoticeWatcher() {
  const { user } = useSession();
  const lookup = useLookup();
  const here = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });
  useWsEvent('chat.message.created', ({ message }) => {
    if (!message.author.id || message.author.id === user.id) return;
    const choices = cardChoices(message);
    if (!choices || choices.answer || choices.addressedTo !== user.id) return;
    const link = chatMessageLink(message);
    if (isLinkOnScreen(link, here)) return;
    noticeIsland.push({
      key: `chat:${message.id}`,
      kind: 'choice',
      sticky: true,
      title: choices.decision
        ? chatMessages.t('notice.waitsForDecision', { name: lookup.actorName(message.author) })
        : chatMessages.t('notice.asksForChoice', { name: lookup.actorName(message.author) }),
      body: choices.question,
      link,
      createdAt: message.createdAt,
    });
  });
  return null;
}

/**
 * PLQ-432: a choice card / decision request in the Inbox and on the Dashboard (`dashboard.decision`, kind
 * `choice`): the same card, answered in place.
 */
export function ChoiceDecisionSlot({ decision, onDecided }: DecisionSlotProps) {
  const messageId = decision.kind === 'choice' ? (decision.ref['messageId'] ?? null) : null;
  const lookup = useLookup();
  const channel = useChannelSummary(decision.ref['channelId'] ?? null);
  const { data: m } = useNoticeMessage(messageId);
  const choices = m ? cardChoices(m) : null;
  if (!m || !choices) return null;
  const canWrite = channel ? channel.isMember && !channel.archivedAt : true;
  return <ChoiceCard message={m} choices={choices} lookup={lookup} canWrite={canWrite} onAnswered={onDecided} />;
}
