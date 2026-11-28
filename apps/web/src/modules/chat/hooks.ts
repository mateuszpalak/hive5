import { useMemo } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { agentStatus, personStatus } from '@/ui';
import { chatApi, chatKeys } from './api';
import { badgeTotal, makeLookup, type NameLookup } from './format';
import type { MentionCandidate } from './mentions';
import type { ChannelSummary, MessagesPage } from './types';

export function useDirectory() {
  const { org } = useSession();
  return useQuery({ queryKey: chatKeys.directory(org.id), queryFn: chatApi.directory, staleTime: 60_000 });
}

export function useLookup(): NameLookup {
  const { data } = useDirectory();
  return useMemo(() => makeLookup(data), [data]);
}

export function useChannels() {
  const { org } = useSession();
  return useQuery({ queryKey: chatKeys.channels(org.id), queryFn: chatApi.channels, staleTime: 30_000 });
}

export function useChannelSummary(channelId: Id | null | undefined): ChannelSummary | undefined {
  const { data } = useChannels();
  return useMemo(() => data?.find((c) => c.id === channelId), [data, channelId]);
}

export function useChannelDetails(channelId: Id) {
  return useQuery({ queryKey: chatKeys.channel(channelId), queryFn: () => chatApi.channel(channelId) });
}

/** Unread badge (mentions + direct messages) — used by the nav item and the platform badge. */
export function useChatBadge(): number {
  const { data } = useChannels();
  return useMemo(() => badgeTotal(data ?? []), [data]);
}

/** Messages of a channel — of one tab for DMs (PLQ-407; null = the main tab). */
export function useMessages(channelId: Id, conversationId: Id | null = null) {
  return useInfiniteQuery({
    queryKey: chatKeys.messages(channelId, conversationId),
    queryFn: ({ pageParam }) => chatApi.messages(channelId, pageParam, conversationId),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: MessagesPage) => (last.hasMore ? last.messages[0]?.createdAt : undefined),
    staleTime: 15_000,
  });
}

/** PLQ-407: tabs of a DM / group DM (only fetched for private conversations I am in). */
export function useConversations(channelId: Id, enabled: boolean) {
  return useQuery({ queryKey: chatKeys.conversations(channelId), queryFn: () => chatApi.conversations(channelId), enabled, staleTime: 15_000 });
}

export function useThread(rootId: Id | null | undefined) {
  return useQuery({ queryKey: chatKeys.thread(rootId ?? ''), queryFn: () => chatApi.thread(rootId!), enabled: !!rootId });
}

/** Remote A2A agents of the org (a2a module; empty when it is not installed). */
export function useRemoteAgentMentionables() {
  const { org } = useSession();
  return useQuery({ queryKey: chatKeys.remoteAgents(org.id), queryFn: chatApi.remoteAgents, staleTime: 60_000, retry: false });
}

export function useMentionCandidates(): MentionCandidate[] {
  const { data } = useDirectory();
  const { data: remote } = useRemoteAgentMentionables();
  const { user } = useSession();
  return useMemo(() => {
    const agentSlugs = new Set((data?.agents ?? []).map((a) => a.slug));
    return [
      ...(data?.agents ?? []).map((a) => ({ kind: 'agent' as const, id: a.id, name: a.name, hint: a.slug, avatar: a.avatar, status: agentStatus(a) })),
      // a Hive5 agent with the same slug wins (the a2a module skips such handles too)
      ...(remote ?? []).filter((r) => !agentSlugs.has(r.slug)).map((r) => ({ kind: 'remote' as const, id: r.id, name: r.name, hint: r.slug, avatar: null })),
      ...(data?.users ?? []).filter((u) => u.id !== user.id).map((u) => ({ kind: 'user' as const, id: u.id, name: u.name, hint: u.email, avatar: u.avatarUrl, status: personStatus(u) })),
    ];
  }, [data, remote, user.id]);
}
