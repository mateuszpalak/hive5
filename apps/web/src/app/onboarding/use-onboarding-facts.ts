import { useQuery } from '@tanstack/react-query';
import type { OrgInvitesResponse, OrgMembersResponse } from '@hive/contracts';
import { roleAtLeast } from '@hive/contracts';
import { api } from '@/lib/api';
import { onboardingFactModule, onboardingFactSource } from '@/lib/provides';
import { isModuleOn } from '@/lib/org-modules';
import { slotEntries } from '@/lib/slots';
import { useSession } from '../session';

/** Read a list, or null when the server does not answer (no access). */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

export const onboardingKeys = {
  all: ['onboarding'] as const,
  facts: (orgId: string, userId: string) => ['onboarding', 'facts', orgId, userId] as const,
};

export interface OnboardingFacts {
  /** my own devices (null: no runners module) */
  devices: number | null;
  /** my Claude account is connected (null: no agents module / no Claude provider) */
  claudeConnected: boolean | null;
  /** agents in the org (null: no agents module) */
  agents: { id: string; name: string }[] | null;
  /** other people in the org, members plus pending invites (admins only; null otherwise) */
  team: number | null;
}

/**
 * D76: what the onboarding needs to know to skip steps that are already done. PLQ-635: the shell
 * reads only the core API (members, invites); devices, the Claude account and the agents come from
 * the modules that own them (`WebModule.onboardingFacts`). A module that is not installed reads
 * nothing and its step is left out.
 */
export function useOnboardingFacts(enabled = true) {
  const { org, user } = useSession();
  const admin = roleAtLeast(org.role, 'admin');
  return useQuery({
    queryKey: onboardingKeys.facts(org.id, user.id),
    enabled,
    staleTime: 10_000,
    queryFn: async (): Promise<OnboardingFacts> => {
      const ctx = { orgId: org.id, userId: user.id, admin };
      // PLQ-639 (D86): a module switched off in the org reads nothing (its step is left out)
      const on = (key: 'devices' | 'claudeConnected' | 'agents') => isModuleOn(onboardingFactModule(key) ?? '');
      const readDevices = on('devices') ? onboardingFactSource('devices') : undefined;
      const readClaude = on('claudeConnected') ? onboardingFactSource('claudeConnected') : undefined;
      const readAgents = on('agents') ? onboardingFactSource('agents') : undefined;
      const [devices, claudeConnected, agents, members, invites] = await Promise.all([
        slotEntries('onboarding.device').length && readDevices ? readDevices(ctx) : null,
        slotEntries('onboarding.ai').length && readClaude ? readClaude(ctx) : null,
        readAgents ? readAgents(ctx) : null,
        admin ? orNull(() => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`)) : null,
        admin ? orNull(() => api.get<OrgInvitesResponse>(`/api/orgs/${org.id}/invites`)) : null,
      ]);
      const pending = invites?.invites.filter((i) => !i.expired).length ?? 0;
      return {
        devices,
        claudeConnected,
        agents,
        team: members ? members.members.length - 1 + pending : null,
      };
    },
  });
}
