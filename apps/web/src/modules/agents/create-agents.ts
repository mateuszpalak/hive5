import { agentResponseSchema } from '@hive/contracts';
import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { Id } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { agentKeys, toAgentBody } from './api';
import { startSetups } from './agent-setup';
import type { AgentDetails, AgentFormValues } from './types';

/**
 * One agent to create. `template` = the catalog agent it is made from (the server remembers it as the
 * agent's `sourceSlug`); `copy` = a second agent from a template the team already has, on purpose (PLQ-629).
 */
export interface NewAgentEntry {
  values: AgentFormValues;
  template?: string;
  copy?: boolean;
}

export function createBody(entry: NewAgentEntry) {
  return { ...toAgentBody(entry.values), ...(entry.template ? { template: entry.template, ...(entry.copy ? { copy: true } : {}) } : {}) };
}

/**
 * The one creation path of the "New agent" dialog (U6), for one agent or a whole team (U7):
 * create the agents, give each a setup checklist, open the first one's DM.
 */
export function useCreateAgents() {
  const { settings, updateSettings, org } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  // a second click before the first render of `busy` must not create the agents twice
  const running = useRef(false);

  const create = async (list: NewAgentEntry[]): Promise<{ created: AgentDetails[]; error: Error | null }> => {
    const created: AgentDetails[] = [];
    let error: Error | null = null;
    if (running.current) return { created, error };
    running.current = true;
    setProgress({ done: 0, total: list.length });
    for (const entry of list) {
      try {
        created.push((await api.post('/api/agents', createBody(entry), agentResponseSchema)).agent);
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
    running.current = false;
    return { created, error };
  };

  return { create, progress, busy: progress !== null };
}
