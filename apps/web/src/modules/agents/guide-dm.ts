import { agentsResponseSchema, isGuideAgent, type Id } from '@hive/contracts';
import { api, startDm } from '@/shell';

export async function openGuideDm(): Promise<Id | null> {
  const { agents } = await api.get('/api/agents', agentsResponseSchema);
  const guide = agents.find(isGuideAgent);
  if (!guide) return null;
  return (await startDm([{ kind: 'agent', id: guide.id }])).id;
}
