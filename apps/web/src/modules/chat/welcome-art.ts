import { ILLUSTRATIONS, resolveAgentAvatar } from '@/ui';
import type { DirectoryAgent } from './types';

/**
 * The plush art of a brand-new conversation's welcome: the agent's own bee (its catalog mascot, or
 * the default bee it always gets when it has no avatar at all, D71), else the generic plush bee.
 */
export function welcomeArt(agent: Pick<DirectoryAgent, 'avatar' | 'slug' | 'name'> | null | undefined): string {
  const image = agent ? resolveAgentAvatar(agent.avatar, agent.slug, agent.slug || agent.name).image : null;
  return image?.startsWith('/mascots/') ? image : ILLUSTRATIONS.bee;
}
