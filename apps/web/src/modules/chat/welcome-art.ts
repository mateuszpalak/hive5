import { ILLUSTRATIONS, resolveAgentAvatar } from '@/ui';
import type { DirectoryAgent } from './types';

export function welcomeArt(agent: Pick<DirectoryAgent, 'avatar' | 'slug' | 'name'> | null | undefined): string {
  const image = agent ? resolveAgentAvatar(agent.avatar, agent.slug, agent.slug || agent.name).image : null;
  return image?.startsWith('/mascots/') ? image : ILLUSTRATIONS.bee;
}
