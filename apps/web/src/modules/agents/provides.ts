import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { agentDetailResponseSchema, agentsResponseSchema, isGuideAgent, providersResponseSchema, providerStatusResponseSchema, type Id } from '@hive/contracts';
import { api, useSession, type ModuleProvides, type OnboardingFactContext, type OnboardingFactSources } from '@/shell';
import { agentKeys, useAgents, useProviderStatus } from './api';
import { ServerSandboxWarning, useServerAgents } from './ServerSandbox';
import { openNewAgent, teamTemplate } from './team-templates';

function useAgentList() {
  const q = useAgents();
  const data = useMemo(() => q.data?.map((a) => ({ ...a, builtIn: isGuideAgent(a) })), [q.data]);
  return { data, isLoading: q.isLoading };
}

function useProviderConnected(provider: string) {
  const q = useProviderStatus(provider);
  return { connected: q.data?.connected, isLoading: q.isLoading };
}

function agentTeamTemplate(id: string): { id: string; name: string } | null {
  const team = teamTemplate(id);
  return team ? { id: team.id, name: team.name } : null;
}

function useAgentProfile(agentId: Id | null | undefined) {
  return useQuery({
    queryKey: agentKeys.detail(agentId ?? ''),
    enabled: Boolean(agentId),
    retry: false,
    queryFn: () => api.get(`/api/agents/${agentId}`, agentDetailResponseSchema),
  });
}

function useOrgAgents() {
  return useAgents();
}

function useProviderNames(): Record<string, string> {
  const { org } = useSession();
  const q = useQuery({
    queryKey: agentKeys.providerNames(org.id),
    queryFn: async () => (await api.get('/api/agents/providers', providersResponseSchema)).providers,
    staleTime: 5 * 60_000,
  });
  return useMemo(() => Object.fromEntries((q.data ?? []).map((p) => [p.id, p.name])), [q.data]);
}

export const agentsProvides: Partial<ModuleProvides> = {
  useAgentProfile,
  useOrgAgents,
  useProviderNames,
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
  return res ? res.agents.filter((a) => !isGuideAgent(a)).map((a) => ({ id: a.id, name: a.name })) : null;
}

export const agentsOnboardingFacts: Partial<OnboardingFactSources> = { claudeConnected, agents };
