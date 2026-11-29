import { agentResponseSchema } from '@hive/contracts';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { Id } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { agentKeys, toAgentBody } from './api';
import { startSetups } from './agent-setup';
import type { AgentDetails, AgentFormValues } from './types';

/**
 * The one creation path of the „Nowy agent” dialog (U6), for one agent or a whole team (U7):
 * create the agents, give each a setup checklist, open the first one's DM.
 */
export function useCreateAgents() {
  const { settings, updateSettings, org } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const create = async (list: AgentFormValues[]): Promise<{ created: AgentDetails[]; error: Error | null }> => {
    const created: AgentDetails[] = [];
    let error: Error | null = null;
    setProgress({ done: 0, total: list.length });
    for (const values of list) {
      try {
        created.push((await api.post('/api/agents', toAgentBody(values), agentResponseSchema)).agent);
        setProgress({ done: created.length, total: list.length });
      } catch (err) {
        error = err as Error;
        break;
      }
    }
    if (created.length > 0) {
      void qc.invalidateQueries({ queryKey: agentKeys.list(org.id) });
      await updateSettings(
        startSetups(
          settings,
          created.map((a) => a.id),
        ),
      ).catch(() => undefined);
      try {
        const { channel } = await api.post<{ channel: { id: Id } }>('/api/chat/dms', { members: [{ kind: 'agent', id: created[0]!.id }] });
        void navigate({ to: '/chat/$channelId', params: { channelId: channel.id } });
      } catch {
        void navigate({ to: '/agents/$agentId', params: { agentId: created[0]!.id } });
      }
    }
    setProgress(null);
    return { created, error };
  };

  return { create, progress, busy: progress !== null };
}
