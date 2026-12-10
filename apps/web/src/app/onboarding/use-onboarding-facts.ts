import { orgInvitesResponseSchema, orgMembersResponseSchema } from '@hive/contracts';
import { useQuery } from '@tanstack/react-query';
import { roleAtLeast } from '@hive/contracts';
import { api } from '@/lib/api';
import { onboardingFactModule, onboardingFactSource } from '@/lib/provides';
import { isModuleOn } from '@/lib/org-modules';
import { slotEntries } from '@/lib/slots';
import { useSession } from '../session';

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
  devices: number | null;
  claudeConnected: boolean | null;
  agents: { id: string; name: string }[] | null;
  team: number | null;
}

export function useOnboardingFacts(enabled = true) {
  const { org, user } = useSession();
  const admin = roleAtLeast(org.role, 'admin');
  return useQuery({
    queryKey: onboardingKeys.facts(org.id, user.id),
    enabled,
    staleTime: 10_000,
    queryFn: async (): Promise<OnboardingFacts> => {
      const ctx = { orgId: org.id, userId: user.id, admin };
      const on = (key: 'devices' | 'claudeConnected' | 'agents') => isModuleOn(onboardingFactModule(key) ?? '');
      const readDevices = on('devices') ? onboardingFactSource('devices') : undefined;
      const readClaude = on('claudeConnected') ? onboardingFactSource('claudeConnected') : undefined;
      const readAgents = on('agents') ? onboardingFactSource('agents') : undefined;
      const [devices, claudeConnected, agents, members, invites] = await Promise.all([
        slotEntries('onboarding.device').length && readDevices ? readDevices(ctx) : null,
        slotEntries('onboarding.ai').length && readClaude ? readClaude(ctx) : null,
        readAgents ? readAgents(ctx) : null,
        admin ? orNull(() => api.get(`/api/orgs/${org.id}/members`, orgMembersResponseSchema)) : null,
        admin ? orNull(() => api.get(`/api/orgs/${org.id}/invites`, orgInvitesResponseSchema)) : null,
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
