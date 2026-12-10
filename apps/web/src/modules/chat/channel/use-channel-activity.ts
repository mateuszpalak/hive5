import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Id } from '@hive/contracts';
import { platform, useWsTopic } from '@/shell';
import { chatApi, chatKeys } from '../api';
import { patchChannel } from '../cache';
import { tabUnread } from '../conversations';
import { activeChannel, activeConversation, rememberChannel, rememberTab } from '../store';
import type { ChannelSummary, ConversationList } from '../types';

export interface ChannelActivityInput {
  orgId: Id;
  channelId: Id;
  conversationId: Id | null;
  channel: ChannelSummary | undefined;
  tabList: ConversationList | undefined;
  tabsEnabled: boolean;
}

function useOpenedLastRead({ channel, conversationId, tabList }: ChannelActivityInput): string | null {
  const openedLastRead = useRef(new Map<string, string | null>());
  const tabKey = conversationId ?? 'main';
  if (!openedLastRead.current.has(tabKey)) {
    if (!conversationId && channel) openedLastRead.current.set(tabKey, channel.lastReadAt);
    else if (conversationId && tabList) openedLastRead.current.set(tabKey, tabUnread(tabList, conversationId).lastReadAt);
  }
  return openedLastRead.current.get(tabKey) ?? null;
}

function useMarkRead({ orgId, channelId, conversationId, channel, tabList, tabsEnabled }: ChannelActivityInput) {
  const qc = useQueryClient();
  const isMember = channel?.isMember ?? false;
  const tabCounts = tabUnread(tabList, conversationId);
  const unread = tabsEnabled ? tabCounts.unread + tabCounts.mentions : (channel?.unread ?? 0) + (channel?.mentions ?? 0);
  const markRead = useCallback(() => {
    if (!isMember || !platform.isForeground()) return;
    if (!tabsEnabled) {
      patchChannel(qc, orgId, channelId, (c) => ({ ...c, unread: 0, mentions: 0 }));
      void chatApi.markRead(channelId).catch(() => {});
      return;
    }
    qc.setQueryData<ConversationList>(chatKeys.conversations(channelId), (d) =>
      d
        ? conversationId
          ? { ...d, conversations: d.conversations.map((c) => (c.id === conversationId ? { ...c, unread: 0, mentions: 0 } : c)) }
          : { ...d, main: { ...d.main, unread: 0, mentions: 0 } }
        : d,
    );
    void chatApi
      .markRead(channelId, undefined, conversationId)
      .then((r) => patchChannel(qc, orgId, channelId, (c) => ({ ...c, unread: r.unread, mentions: r.mentions })))
      .catch(() => {});
  }, [qc, orgId, channelId, isMember, tabsEnabled, conversationId]);
  useEffect(() => {
    if (unread > 0) markRead();
  }, [unread, markRead]);
  useEffect(() => {
    markRead();
    const onVisible = () => document.visibilityState === 'visible' && markRead();
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [markRead]);
}

export function useChannelActivity(input: ChannelActivityInput): string | null {
  const { orgId, channelId, conversationId, channel, tabsEnabled } = input;
  const lastReadAt = useOpenedLastRead(input);
  useWsTopic(channel && !channel.isMember ? `channel:${channelId}` : null);

  useEffect(() => {
    activeChannel.set(channelId);
    rememberChannel(orgId, channelId);
    return () => {
      if (activeChannel.get() === channelId) activeChannel.set(null);
    };
  }, [channelId, orgId]);

  useEffect(() => {
    activeConversation.set(conversationId);
    if (tabsEnabled) rememberTab(channelId, conversationId);
    return () => {
      if (activeConversation.get() === conversationId) activeConversation.set(null);
    };
  }, [channelId, conversationId, tabsEnabled]);

  useMarkRead(input);
  return lastReadAt;
}
