import { agentsResponseSchema, providersResponseSchema, providerStatusResponseSchema } from '@hive/contracts';
import { api, type ModuleProvides, type OnboardingFactContext, type OnboardingFactSources } from '@/shell';
import { useAgents, useProviderStatus } from './api';
import { ServerSandboxWarning, useServerAgents } from './ServerSandbox';
import { openNewAgent, teamTemplate } from './team-templates';

function useAgentList() {
  const q = useAgents();
  return { data: q.data, isLoading: q.isLoading };
}

function useProviderConnected(provider: string) {
  const q = useProviderStatus(provider);
  return { connected: q.data?.connected, isLoading: q.isLoading };
}

function agentTeamTemplate(id: string): { id: string; name: string } | null {
  const team = teamTemplate(id);
  return team ? { id: team.id, name: team.name } : null;
}

export const agentsProvides: Partial<ModuleProvides> = {
  useServerAgents,
  ServerSandboxWarning,
  useAgentList,
  useProviderConnected,
  openNewAgent,
  agentTeamTemplate,
};

async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

async function claudeConnected({ admin }: OnboardingFactContext): Promise<boolean | null> {
  const providers = await orNull(() => api.get('/api/agents/providers', providersResponseSchema));
  const claude = providers?.providers.find((p) => p.id === 'claude' && p.available);
  if (!claude || claude.installed === false) return admin && providers ? false : null;
  return (await orNull(() => api.get('/api/agents/providers/claude/status', providerStatusResponseSchema)))?.status.connected ?? false;
}

async function agents(): Promise<{ id: string; name: string }[] | null> {
  const res = await orNull(() => api.get('/api/agents', agentsResponseSchema));
  return res ? res.agents.map((a) => ({ id: a.id, name: a.name })) : null;
}

export const agentsOnboardingFacts: Partial<OnboardingFactSources> = { claudeConnected, agents };
