import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Id } from '@hive/contracts';
import { chatApi, chatKeys } from '../api';
import { stoppableRuns, stopTitle, useComposerCommands } from '../composer-commands';
import type { MessageActions } from '../components/MessageItem';
import { dmPeer, isDirect, type NameLookup } from '../format';
import type { usePostMessage } from '../useChatActions';
import type { ChannelSummary, ChatMessage, Directory } from '../types';
import type { HandoffDraft } from './use-channel-ui';

export interface ChannelCommandsInput {
  channelId: Id;
  channel: ChannelSummary | undefined;
  me: Id;
  moderator: boolean;
  writable: boolean;
  messages: ChatMessage[];
  directory: Directory | undefined;
  lookup: NameLookup;
  post: ReturnType<typeof usePostMessage>;
  actions: MessageActions;
  openTask: (m: ChatMessage) => void;
  openHandoff: (v: HandoffDraft) => void;
}

export function useChannelCommands({ channelId, channel, me, moderator, writable, messages, directory, lookup, post, actions, openTask, openHandoff }: ChannelCommandsInput) {
  const channelMembers = useQuery({
    queryKey: chatKeys.members(channelId),
    queryFn: () => chatApi.members(channelId),
    enabled: Boolean(channel && !isDirect(channel) && channel.isMember && !channel.archivedAt),
    staleTime: 300_000,
  });
  const peerAgent = channel ? dmPeer(channel, me) : null;
  const runs = useMemo(() => (writable ? stoppableRuns(messages, me, moderator) : []), [writable, messages, me, moderator]);
  const stopRuns = useCallback(() => runs.forEach((m) => actions.onCancelAgent(m)), [runs, actions]);
  const commands = useComposerCommands({
    channel,
    directory,
    memberAgentIds:
      channel && isDirect(channel) ? (channel.members ?? []).filter((m) => m.kind === 'agent').map((m) => m.id) : (channelMembers.data ?? []).filter((m) => m.kind === 'agent').map((m) => m.id),
    dmAgentId: peerAgent?.kind === 'agent' ? peerAgent.id : null,
    messages,
    post,
    openTask,
    openHandoff,
    onStop: runs.length ? stopRuns : null,
  });
  const stop = runs.length ? { title: stopTitle(runs, lookup), onStop: stopRuns } : null;
  return { commands, stop };
}
