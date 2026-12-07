import { useCallback, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Attachment, Id } from '@hive/contracts';
import { platform, useSession } from '@/shell';
import { toast } from '@/ui';
import { chatApi, chatKeys } from './api';
import { applyMessage, removeMessage, setReactions, toggleReactionLocal, type MessagesData } from './cache';
import type { MessageActions } from './components/MessageItem';
import { openReminderDialog } from './reminders/hooks';
import type { ChatMessage, ThreadData } from './types';
import { chatMessages } from './messages';

/** Deep link of a message: channel, DM tab (`c`, PLQ-407), thread, message. */
export function messageLink(m: Pick<ChatMessage, 'id' | 'channelId' | 'threadId' | 'conversationId'>): string {
  const q = new URLSearchParams();
  if (m.conversationId) q.set('c', m.conversationId);
  if (m.threadId) q.set('thread', m.threadId);
  q.set('message', m.id);
  return `/chat/${m.channelId}?${q.toString()}`;
}

function newClientId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Optimistic send into a channel or a thread. Returns false when sending failed (keeps the text), else the message id. */
/** D82: options of one message set in the composer bar (e.g. "Plan": its agents plan first) */
export interface MessageOptions {
  planFirst?: boolean;
  /** D83: where its agents work (my device, a project repository) */
  runnerTarget?: string;
  repoId?: string;
}

export function useSendMessage(channelId: Id, threadId: Id | null = null, opts: { alsoSendToChannel?: boolean; conversationId?: Id | null } = {}) {
  const post = usePostMessage(channelId, threadId, opts);
  // PLQ-431: the posted message's id goes back to the composer (its tokens are told they were sent)
  return useCallback(
    async (body: string, attachments: Attachment[] = [], options?: MessageOptions): Promise<false | { messageId: Id }> => {
      const message = await post(body, attachments, options);
      return message ? { messageId: message.id } : false;
    },
    [post],
  );
}

/** Like `useSendMessage`, but resolves with the posted message (null when sending failed). */
export function usePostMessage(channelId: Id, threadId: Id | null = null, opts: { alsoSendToChannel?: boolean; conversationId?: Id | null } = {}) {
  const qc = useQueryClient();
  const { user } = useSession();
  const alsoSend = threadId !== null && opts.alsoSendToChannel === true;
  // PLQ-407: tab of a DM (thread replies follow their root on the server anyway)
  const conversationId = opts.conversationId ?? null;
  return useCallback(
    async (body: string, attachments: Attachment[] = [], options?: MessageOptions): Promise<ChatMessage | null> => {
      const clientId = newClientId();
      const optimistic: ChatMessage = {
        id: `pending-${clientId}`,
        channelId,
        threadId,
        author: { kind: 'user', id: user.id },
        body,
        mentions: [],
        reactions: [],
        attachments,
        replyCount: 0,
        metadata: { clientId },
        editedAt: null,
        deletedAt: null,
        createdAt: new Date().toISOString(),
        pending: true,
        ...(alsoSend ? { alsoSentToChannel: true } : {}),
        ...(conversationId ? { conversationId } : {}),
      };
      applyMessage(qc, optimistic);
      try {
        const message = await chatApi.post(channelId, {
          body,
          threadId,
          clientId,
          ...(attachments.length ? { attachmentIds: attachments.map((a) => a.id) } : {}),
          ...(alsoSend ? { alsoSendToChannel: true } : {}),
          ...(conversationId && !threadId ? { conversationId } : {}),
          ...(options?.planFirst ? { planFirst: true } : {}),
          ...(options?.runnerTarget ? { runnerTarget: options.runnerTarget } : {}),
          ...(options?.repoId ? { repoId: options.repoId } : {}),
        });
        applyMessage(qc, message);
        return message;
      } catch (err) {
        // drop the optimistic row; the composer keeps the text so the user can retry
        removeOptimistic(qc, channelId, threadId, optimistic.id);
        toast.error(chatMessages.t('sendFailed'), { description: (err as Error).message });
        return null;
      }
    },
    [qc, channelId, threadId, user.id, alsoSend, conversationId],
  );
}

function removeOptimistic(qc: ReturnType<typeof useQueryClient>, channelId: Id, threadId: Id | null, id: Id) {
  if (threadId) qc.setQueryData<ThreadData>(chatKeys.thread(threadId), (d) => (d ? { ...d, replies: d.replies.filter((m) => m.id !== id) } : d));
  // channel timeline (also holds optimistic "Also send to the channel" replies)
  qc.setQueriesData<MessagesData>({ queryKey: chatKeys.messagesAll(channelId) }, (d) => (d ? { ...d, pages: d.pages.map((p) => ({ ...p, messages: p.messages.filter((m) => m.id !== id) })) } : d));
}

export interface ChatDialogsState {
  taskFor: ChatMessage | null;
  knowledgeFor: ChatMessage | null;
  deleteFor: ChatMessage | null;
  setTaskFor(m: ChatMessage | null): void;
  setKnowledgeFor(m: ChatMessage | null): void;
  setDeleteFor(m: ChatMessage | null): void;
  confirmDelete(): Promise<void>;
  deleting: boolean;
}

/** Message actions shared by the channel view and the thread panel. */
export function useChatActions(opts: { onReply: (m: ChatMessage) => void }): { actions: MessageActions; dialogs: ChatDialogsState } {
  const qc = useQueryClient();
  const { user } = useSession();
  const [taskFor, setTaskFor] = useState<ChatMessage | null>(null);
  const [knowledgeFor, setKnowledgeFor] = useState<ChatMessage | null>(null);
  const [deleteFor, setDeleteFor] = useState<ChatMessage | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { onReply } = opts;

  const actions = useMemo<MessageActions>(
    () => ({
      onReply,
      onReact: (m, emoji) => {
        const before = m.reactions;
        setReactions(qc, m.channelId, m.id, toggleReactionLocal(before, emoji, user.id));
        chatApi
          .react(m.id, emoji)
          .then((reactions) => setReactions(qc, m.channelId, m.id, reactions))
          .catch((err: Error) => {
            setReactions(qc, m.channelId, m.id, before);
            toast.error(chatMessages.t('reactFailed'), { description: err.message });
          });
      },
      onEdit: async (m, body) => {
        try {
          const message = await chatApi.edit(m.id, body);
          applyMessage(qc, message);
        } catch (err) {
          toast.error(chatMessages.t('editFailed'), { description: (err as Error).message });
          throw err;
        }
      },
      onDelete: (m) => setDeleteFor(m),
      onCreateTask: (m) => setTaskFor(m),
      onSaveKnowledge: (m) => setKnowledgeFor(m),
      onCopyLink: (m) => {
        const path = messageLink(m);
        const url = platform.isNative ? path : `${window.location.origin}${path}`;
        void navigator.clipboard
          ?.writeText(url)
          .then(() => toast.success(chatMessages.t('linkCopied')))
          .catch(() => toast.error(chatMessages.t('linkCopyFailed')));
      },
      onRemind: (m) => openReminderDialog({ mode: 'message', message: m }),
      onCancelAgent: (m) => {
        void chatApi
          .cancelAgent(m.id)
          .then((r) => !r.cancelled && toast.info(chatMessages.t('replyFinished')))
          .catch((err: Error) => toast.error(chatMessages.t('stopFailed'), { description: err.message }));
      },
    }),
    [qc, user.id, onReply],
  );

  const confirmDelete = useCallback(async () => {
    if (!deleteFor) return;
    setDeleting(true);
    try {
      await chatApi.remove(deleteFor.id);
      removeMessage(qc, deleteFor.channelId, deleteFor.id, deleteFor.threadId);
      setDeleteFor(null);
    } catch (err) {
      toast.error(chatMessages.t('deleteFailed'), { description: (err as Error).message });
    } finally {
      setDeleting(false);
    }
  }, [deleteFor, qc]);

  return { actions, dialogs: { taskFor, knowledgeFor, deleteFor, setTaskFor, setKnowledgeFor, setDeleteFor, confirmDelete, deleting } };
}
