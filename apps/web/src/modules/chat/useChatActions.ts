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

function newClientId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Optimistic send into a channel or a thread. Returns false when sending failed (keeps the text). */
export function useSendMessage(channelId: Id, threadId: Id | null = null, opts: { alsoSendToChannel?: boolean } = {}) {
  const qc = useQueryClient();
  const { user } = useSession();
  const alsoSend = threadId !== null && opts.alsoSendToChannel === true;
  return useCallback(
    async (body: string, attachments: Attachment[] = []): Promise<boolean> => {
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
      };
      applyMessage(qc, optimistic);
      try {
        const message = await chatApi.post(channelId, {
          body,
          threadId,
          clientId,
          ...(attachments.length ? { attachmentIds: attachments.map((a) => a.id) } : {}),
          ...(alsoSend ? { alsoSendToChannel: true } : {}),
        });
        applyMessage(qc, message);
        return true;
      } catch (err) {
        // drop the optimistic row; the composer keeps the text so the user can retry
        removeOptimistic(qc, channelId, threadId, optimistic.id);
        toast.error('Nie udało się wysłać wiadomości', { description: (err as Error).message });
        return false;
      }
    },
    [qc, channelId, threadId, user.id, alsoSend],
  );
}

function removeOptimistic(qc: ReturnType<typeof useQueryClient>, channelId: Id, threadId: Id | null, id: Id) {
  if (threadId) qc.setQueryData<ThreadData>(chatKeys.thread(threadId), (d) => (d ? { ...d, replies: d.replies.filter((m) => m.id !== id) } : d));
  // channel timeline (also holds optimistic „Wyślij też na kanał” replies)
  qc.setQueryData<MessagesData>(chatKeys.messages(channelId), (d) =>
    d ? { ...d, pages: d.pages.map((p) => ({ ...p, messages: p.messages.filter((m) => m.id !== id) })) } : d,
  );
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
            toast.error('Nie udało się dodać reakcji', { description: err.message });
          });
      },
      onEdit: async (m, body) => {
        try {
          const message = await chatApi.edit(m.id, body);
          applyMessage(qc, message);
        } catch (err) {
          toast.error('Nie udało się zapisać zmian', { description: (err as Error).message });
          throw err;
        }
      },
      onDelete: (m) => setDeleteFor(m),
      onCreateTask: (m) => setTaskFor(m),
      onSaveKnowledge: (m) => setKnowledgeFor(m),
      onCopyLink: (m) => {
        const path = `/chat/${m.channelId}?${m.threadId ? `thread=${m.threadId}&` : ''}message=${m.id}`;
        const url = platform.isNative ? path : `${window.location.origin}${path}`;
        void navigator.clipboard
          ?.writeText(url)
          .then(() => toast.success('Skopiowano link do wiadomości'))
          .catch(() => toast.error('Nie udało się skopiować linku'));
      },
      onRemind: (m) => openReminderDialog({ mode: 'message', message: m }),
      onCancelAgent: (m) => {
        void chatApi
          .cancelAgent(m.id)
          .then((r) => !r.cancelled && toast.info('Odpowiedź już się zakończyła'))
          .catch((err: Error) => toast.error('Nie udało się przerwać', { description: err.message }));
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
      toast.error('Nie udało się usunąć wiadomości', { description: (err as Error).message });
    } finally {
      setDeleting(false);
    }
  }, [deleteFor, qc]);

  return { actions, dialogs: { taskFor, knowledgeFor, deleteFor, setTaskFor, setKnowledgeFor, setDeleteFor, confirmDelete, deleting } };
}
