import { useEffect } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { isGuideAgent, type AgentDetails, type ChatChannelView } from '@hive/contracts';
import { platform, useChatChannels, type CompanionLook } from '@/shell';
import { useAgents } from './api';
import { openGuideDm } from './guide-dm';

type GuideLike = Pick<AgentDetails, 'id' | 'name' | 'avatar'> & { source: string; sourceSlug: string | null };
type ChannelLike = Pick<ChatChannelView, 'kind' | 'members' | 'unread' | 'mentions'>;

export function guideCompanionLook(agents: readonly GuideLike[] | undefined, channels: readonly ChannelLike[] | undefined): CompanionLook | null {
  const guide = agents?.find(isGuideAgent);
  if (!guide) return null;
  const attention = !!channels?.some((c) => c.kind === 'dm' && (c.unread > 0 || c.mentions > 0) && !!c.members?.some((m) => m.kind === 'agent' && m.id === guide.id));
  return { name: guide.name, avatar: guide.avatar, attention };
}

function Bridge() {
  const navigate = useNavigate();
  const agents = useAgents();
  const channels = useChatChannels();
  const look = guideCompanionLook(agents.data, channels.data);

  useEffect(() => {
    if (look) void platform.companion.setLook(look);
  });

  useEffect(
    () =>
      platform.companion.onOpenGuide(() => {
        void openGuideDm()
          .catch(() => null)
          .then((id) => navigate({ to: id ? `/chat/${id}` : '/agents' }));
      }),
    [navigate],
  );
  return null;
}

export function GuideCompanionBridge() {
  return platform.companion.available ? <Bridge /> : null;
}
