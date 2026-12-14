import { Hash, Lock, Users } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { Avatar, AvatarStack } from '@/ui';
import { dmPeer, groupMembers } from '../format';
import { useDirectory } from '../hooks';
import type { ChannelSummary } from '../types';
import { chatViewMessages } from '../view.messages';

const { t } = chatViewMessages;

export function ChannelIcon({ channel, me, size = 'sm' }: { channel: ChannelSummary; me: Id; size?: 'xs' | 'sm' | 'lg' | 'xl' }) {
  const { data } = useDirectory();
  const icon = size === 'xs' ? 'size-4 text-current' : size === 'xl' ? 'size-7 text-muted' : 'size-5 text-muted';
  if (channel.kind === 'public') return <Hash className={icon} />;
  if (channel.kind === 'private') return <Lock className={icon} />;
  const peer = dmPeer(channel, me);
  if (!peer) {
    const group = groupMembers(channel, me, data);
    if (group.length) return <AvatarStack members={group} size={size === 'xl' || size === 'lg' ? 'md' : size} />;
    return <Users className={icon} />;
  }
  if (peer.kind === 'agent') {
    const a = data?.agents.find((x) => x.id === peer.id);
    return <Avatar name={a?.name ?? t('agent')} src={a?.avatar ?? null} slug={a?.slug ?? null} kind="agent" size={size} />;
  }
  const u = data?.users.find((x) => x.id === peer.id);
  return <Avatar name={u?.name ?? '?'} src={u?.avatarUrl ?? null} size={size} />;
}
