import { api, type ModuleProvides, type OnboardingFactContext, type OnboardingFactSources } from '@/shell';
import { useAgents, useProviderStatus } from './api';
import { ServerSandboxWarning, useServerAgents } from './ServerSandbox';
import { openNewAgent, teamTemplate } from './team-templates';

/**
 * PLQ-635 (PLQ-624): what the agents module provides to the shell and other modules
 * (`WebModule.provides`) and the onboarding facts it reads. The Dashboard's "First steps" bar and the
 * runners module's device choice use these through '@/shell' instead of importing this module.
 */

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

/** Read a list, or null when the server does not answer (no access, or an older server). */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

/**
 * D76: my Claude account, connected or not. Without Claude installed in the org only an admin gets
 * the step (they can install it there); for a member it is left out (null).
 */
async function claudeConnected({ admin }: OnboardingFactContext): Promise<boolean | null> {
  const providers = await orNull(() => api.get<{ providers: { id: string; available: boolean; installed?: boolean }[] }>('/api/agents/providers'));
  const claude = providers?.providers.find((p) => p.id === 'claude' && p.available);
  if (!claude || claude.installed === false) return admin && providers ? false : null;
  return (await orNull(() => api.get<{ status: { connected: boolean } }>('/api/agents/providers/claude/status')))?.status.connected ?? false;
}

async function agents(): Promise<{ id: string; name: string }[] | null> {
  const res = await orNull(() => api.get<{ agents: { id: string; name: string }[] }>('/api/agents'));
  return res ? res.agents.map((a) => ({ id: a.id, name: a.name })) : null;
}

export const agentsOnboardingFacts: Partial<OnboardingFactSources> = { claudeConnected, agents };
