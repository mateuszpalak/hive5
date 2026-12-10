import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { ChatConversationSummary, Id } from '@hive/contracts';
import { toast } from '@/ui';
import { chatApi } from '../api';
import type { ComposerHandle } from '../components/Composer';
import { openTabs } from '../components/ConversationTabs';
import { conversationLabel, tabAfterClose } from '../conversations';
import { lastTab } from '../store';
import type { ConversationList } from '../types';
import { chatViewMessages } from '../view.messages';
import { useTabMutations } from './use-tab-mutations';

const { t } = chatViewMessages;

export type ChatSearch = { c?: string; thread?: string; message?: string };

export interface ConversationTabsInput {
  channelId: Id;
  conversationId: Id | null;
  tabList: ConversationList | undefined;
  tabsEnabled: boolean;
  search: ChatSearch;
  composerRef: RefObject<ComposerHandle | null>;
}

function useTabNavigationEffects({ channelId, conversationId, tabList, tabsEnabled, search }: ConversationTabsInput, selectTab: (id: Id | null, opts?: { replace?: boolean }) => void) {
  const navigate = useNavigate();
  const linkTarget = !search.c ? (search.message ?? search.thread ?? null) : null;
  useEffect(() => {
    if (!linkTarget || !tabsEnabled) return;
    let cancelled = false;
    chatApi
      .message(linkTarget)
      .then((m) => {
        if (!cancelled && m.channelId === channelId && m.conversationId)
          void navigate({ to: '/chat/$channelId', params: { channelId }, search: { ...search, c: m.conversationId }, replace: true } as never);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkTarget, tabsEnabled, channelId]);

  const restored = useRef(false);
  useEffect(() => {
    if (!tabList || restored.current) return;
    restored.current = true;
    if (conversationId && !tabList.conversations.some((c) => c.id === conversationId)) {
      selectTab(null, { replace: true });
      return;
    }
    if (conversationId || linkTarget) return;
    const last = lastTab(channelId);
    if (last && tabList.conversations.some((c) => c.id === last && !c.hidden && !c.archivedAt)) selectTab(last, { replace: true });
  }, [tabList, conversationId, linkTarget, channelId, selectTab]);
}

export function useConversationTabs(input: ConversationTabsInput) {
  const { channelId, conversationId, tabList, composerRef } = input;
  const navigate = useNavigate();
  const selectTab = useCallback(
    (id: Id | null, opts: { replace?: boolean } = {}) =>
      void navigate({ to: '/chat/$channelId', params: { channelId }, search: id ? { c: id } : {}, ...(opts.replace ? { replace: true } : {}) } as never),
    [navigate, channelId],
  );
  const openIds = useMemo(() => openTabs(tabList, conversationId).map((c) => c.id), [tabList, conversationId]);
  const mutations = useTabMutations({ channelId, conversationId, openIds, selectTab, composerRef });
  const { updateTab, deletedHere } = mutations;

  const closeTab = useCallback(
    (c: ChatConversationSummary) => {
      if (c.id === conversationId) selectTab(tabAfterClose(openIds, c.id));
      updateTab.mutate({ conversation: c, patch: { hidden: true } });
    },
    [conversationId, openIds, selectTab, updateTab],
  );
  const reopenTab = (c: ChatConversationSummary) => {
    updateTab.mutate({ conversation: c, patch: { archived: false, hidden: false } });
    selectTab(c.id);
  };
  const archiveTab = (c: ChatConversationSummary) => {
    if (c.id === conversationId) selectTab(tabAfterClose(openIds, c.id));
    updateTab.mutate(
      { conversation: c, patch: { archived: true } },
      {
        onSuccess: () => toast.success(t('tabArchived', { name: conversationLabel(c) }), { description: t('tabArchivedHint'), action: { label: t('undo'), onClick: () => reopenTab(c) } }),
      },
    );
  };

  const listedIds = useRef<Set<Id> | null>(null);
  useEffect(() => {
    if (!tabList) return;
    const ids = new Set(tabList.conversations.map((c) => c.id));
    if (conversationId && listedIds.current?.has(conversationId) && !ids.has(conversationId) && deletedHere.current !== conversationId) selectTab(null, { replace: true });
    listedIds.current = ids;
  }, [tabList, conversationId, selectTab, deletedHere]);
  useTabNavigationEffects(input, selectTab);

  return { ...mutations, selectTab, openIds, closeTab, archiveTab, reopenTab };
}

export type ConversationTabsState = ReturnType<typeof useConversationTabs>;
