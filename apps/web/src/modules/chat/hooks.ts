import { useMemo } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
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

export function useMessages(channelId: Id) {
  return useInfiniteQuery({
    queryKey: chatKeys.messages(channelId),
    queryFn: ({ pageParam }) => chatApi.messages(channelId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: MessagesPage) => (last.hasMore ? last.messages[0]?.createdAt : undefined),
    staleTime: 15_000,
  });
}

export function useThread(rootId: Id | null | undefined) {
  return useQuery({ queryKey: chatKeys.thread(rootId ?? ''), queryFn: () => chatApi.thread(rootId!), enabled: !!rootId });
}

export function useMentionCandidates(): MentionCandidate[] {
  const { data } = useDirectory();
  const { user } = useSession();
  return useMemo(
    () => [
      ...(data?.agents ?? []).map((a) => ({ kind: 'agent' as const, id: a.id, name: a.name, hint: a.slug, avatar: a.avatar })),
      ...(data?.users ?? []).filter((u) => u.id !== user.id).map((u) => ({ kind: 'user' as const, id: u.id, name: u.name, hint: u.email, avatar: u.avatarUrl })),
    ],
    [data, user.id],
  );
}
