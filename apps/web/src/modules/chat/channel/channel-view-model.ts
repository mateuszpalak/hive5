import type { Id } from '@hive/contracts';
import { agentStatus, personStatus } from '@/ui';
import { channelTitle, dmPeer, groupMembers, isDirect, type NameLookup } from '../format';
import type { ChannelSummary, Directory } from '../types';

export interface ChannelViewModelInput {
  channel: ChannelSummary;
  me: Id;
  details: { canWrite?: boolean; canManage?: boolean } | undefined;
  directory: Directory | undefined;
  lookup: NameLookup;
  isAdmin: boolean;
}

export function channelViewModel({ channel, me, details, directory, lookup, isAdmin }: ChannelViewModelInput) {
  const isMember = channel.isMember;
  const direct = isDirect(channel);
  const title = channelTitle(channel, me, lookup);
  const canWrite = details?.canWrite ?? (isMember && !channel.archivedAt);
  const canManage = details?.canManage ?? false;
  const canModerate = isAdmin || canManage;
  const peer = dmPeer(channel, me);
  const grouped = !peer && direct && groupMembers(channel, me, directory).length > 0;
  const agentPeer = peer?.kind === 'agent' ? directory?.agents.find((a) => a.id === peer.id) : undefined;
  const peerStatus = agentPeer ? agentStatus(agentPeer) : peer?.kind === 'user' ? personStatus(directory?.users.find((u) => u.id === peer.id)) : null;
  return { channel, me, isMember, direct, title, canWrite, canManage, canModerate, peer, grouped, agentPeer, peerStatus };
}

export type ChannelViewModel = ReturnType<typeof channelViewModel>;
