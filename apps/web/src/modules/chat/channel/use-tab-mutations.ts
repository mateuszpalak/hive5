import { useRef, useState, type RefObject } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ChatConversationSummary, Id } from '@hive/contracts';
import { toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import type { ComposerHandle } from '../components/Composer';
import { conversationLabel, tabAfterClose } from '../conversations';
import type { ConversationList } from '../types';
import { chatViewMessages } from '../view.messages';
import { errorMessage } from '@hive/contracts';

const { t } = chatViewMessages;

export type TabPatch = { title?: string; archived?: boolean; hidden?: boolean };

export interface TabMutationsInput {
  channelId: Id;
  conversationId: Id | null;
  openIds: Id[];
  selectTab: (id: Id | null, opts?: { replace?: boolean }) => void;
  composerRef: RefObject<ComposerHandle | null>;
}

export function useTabMutations({ channelId, conversationId, openIds, selectTab, composerRef }: TabMutationsInput) {
  const qc = useQueryClient();
  const setList = (fn: (d: ConversationList) => ConversationList) => qc.setQueryData<ConversationList>(chatKeys.conversations(channelId), (d) => (d ? fn(d) : d));
  const refreshTabs = () => void qc.invalidateQueries({ queryKey: chatKeys.conversations(channelId) });
  const replaceTab = (c: ChatConversationSummary) => setList((d) => ({ ...d, conversations: d.conversations.map((x) => (x.id === c.id ? c : x)) }));
  const deletedHere = useRef<Id | null>(null);
  const [deletingTab, setDeletingTab] = useState<ChatConversationSummary | null>(null);

  const createTab = useMutation({
    mutationFn: () => chatApi.createConversation(channelId),
    onSuccess: (c) => {
      setList((d) => ({ ...d, conversations: [...d.conversations.filter((x) => x.id !== c.id), c] }));
      refreshTabs();
      selectTab(c.id);
      requestAnimationFrame(() => composerRef.current?.focus());
    },
    onError: (err) => toast.error(t('newTabFailed'), { description: errorMessage(err) }),
  });
  const updateTab = useMutation({
    mutationFn: (v: { conversation: ChatConversationSummary; patch: TabPatch }) => chatApi.updateConversation(v.conversation.id, v.patch),
    onMutate: ({ conversation, patch }) => {
      const local: Partial<ChatConversationSummary> = {
        ...(patch.title !== undefined ? { title: patch.title.trim() || conversation.title } : {}),
        ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
        ...(patch.archived !== undefined ? { archivedAt: patch.archived ? new Date().toISOString() : null, hidden: patch.archived } : {}),
      };
      setList((d) => ({ ...d, conversations: d.conversations.map((x) => (x.id === conversation.id ? { ...x, ...local } : x)) }));
    },
    onSettled: (_c, err) => err && refreshTabs(),
    onSuccess: (c) => {
      replaceTab(c);
      refreshTabs();
    },
    onError: (err) => toast.error(t('tabChangeFailed'), { description: errorMessage(err) }),
  });
  const continueImport = useMutation({
    mutationFn: (id: Id) => chatApi.continueImport(id),
    onSuccess: (c) => {
      replaceTab(c);
      refreshTabs();
      requestAnimationFrame(() => composerRef.current?.focus());
    },
    onError: (err) => toast.error(t('continueFailed'), { description: errorMessage(err) }),
  });
  const deleteTab = useMutation({
    mutationFn: (c: ChatConversationSummary) => chatApi.deleteConversation(c.id),
    onSuccess: (_r, c) => {
      deletedHere.current = c.id;
      if (c.id === conversationId) selectTab(tabAfterClose(openIds, c.id), { replace: true });
      setList((d) => ({ ...d, conversations: d.conversations.filter((x) => x.id !== c.id) }));
      qc.removeQueries({ queryKey: chatKeys.messages(channelId, c.id) });
      refreshTabs();
      setDeletingTab(null);
      toast.success(t('deleteTab.done', { name: conversationLabel(c) }));
    },
    onError: (err) => toast.error(t('deleteTab.failed'), { description: errorMessage(err) }),
  });

  return { createTab, updateTab, continueImport, deleteTab, deletingTab, setDeletingTab, deletedHere };
}
