import { agentResponseSchema, openDmResponseSchema, toError } from '@hive/contracts';
import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, catalogKeys, useSession } from '@/shell';
import { agentKeys, toAgentBody } from './api';
import { startSetups } from './agent-setup';
import type { AgentDetails, AgentFormValues } from './types';

export interface NewAgentEntry {
  values: AgentFormValues;
  template?: string;
  copy?: boolean;
}

export function createBody(entry: NewAgentEntry) {
  return { ...toAgentBody(entry.values), ...(entry.template ? { template: entry.template, ...(entry.copy ? { copy: true } : {}) } : {}) };
}

export function useCreateAgents() {
  const { settings, updateSettings, org } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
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
        error = toError(err);
        break;
      }
    }
    if (created.length > 0) {
      void qc.invalidateQueries({ queryKey: agentKeys.list(org.id) });
      if (list.some((e) => e.template)) void qc.invalidateQueries({ queryKey: catalogKeys.all(org.id) });
      await updateSettings(
        startSetups(
          settings,
          created.map((a) => a.id),
        ),
      ).catch(() => undefined);
      try {
        const { channel } = await api.post('/api/chat/dms', { members: [{ kind: 'agent', id: created[0]!.id }] }, openDmResponseSchema);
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
