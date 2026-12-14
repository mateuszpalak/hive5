import type { PublishPayload } from '@/shell';
import { profileMessages } from './profile.messages';
import type { AgentDetails } from './types';

const { t: tr } = profileMessages;

export function agentPublishPayload(agent: AgentDetails): PublishPayload {
  return {
    kind: 'agent',
    slug: agent.slug,
    name: agent.name,
    description: agent.description || agent.role || '',
    icon: agent.avatar,
    category: 'agents',
    content: agent.instructions || `# ${agent.name}\n`,
    agent: {
      role: agent.role || agent.name,
      persona: [agent.persona, agent.traits?.length ? tr('publish.traits', { traits: agent.traits.join(', ') }) : ''].filter(Boolean).join('\n\n'),
      model: agent.model ?? 'sonnet',
      provider: agent.provider,
      permissions: agent.permissions,
      skills: agent.skills,
      apps: agent.apps,
      avatar: agent.avatar,
    },
  };
}
