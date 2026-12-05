import { useQuery } from '@tanstack/react-query';
import type { DevicesResponse, OrgInvitesResponse, OrgMembersResponse } from '@hive/contracts';
import { roleAtLeast } from '@hive/contracts';
import { api } from '@/lib/api';
import { slotEntries } from '@/lib/slots';
import { ownDevices } from '../AddDevice';
import { useSession } from '../session';

/** Read a list, or null when the server does not answer (its module is not installed, or no access). */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

/**
 * My Claude account: connected or not. Without Claude installed in the org only an admin gets the
 * step (they can install it there); for a member it is left out (null).
 */
async function claudeStatus(admin: boolean): Promise<{ status: { connected: boolean } } | null> {
  const providers = await orNull(() => api.get<{ providers: { id: string; available: boolean; installed?: boolean }[] }>('/api/agents/providers'));
  const claude = providers?.providers.find((p) => p.id === 'claude' && p.available);
  if (!claude || claude.installed === false) return admin && providers ? { status: { connected: false } } : null;
  return (await orNull(() => api.get<{ status: { connected: boolean } }>('/api/agents/providers/claude/status'))) ?? { status: { connected: false } };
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
 * D76: what the onboarding needs to know to skip steps that are already done. The app layer reads the
 * HTTP API directly (it may not import web modules); a module that is not installed answers with an
 * error and its step is left out.
 */
export function useOnboardingFacts(enabled = true) {
  const { org, user } = useSession();
  const admin = roleAtLeast(org.role, 'admin');
  return useQuery({
    queryKey: onboardingKeys.facts(org.id, user.id),
    enabled,
    staleTime: 10_000,
    queryFn: async (): Promise<OnboardingFacts> => {
      const [devices, claude, agents, members, invites] = await Promise.all([
        slotEntries('onboarding.device').length ? orNull(() => api.get<DevicesResponse>('/api/runners/devices')) : null,
        slotEntries('onboarding.ai').length ? claudeStatus(admin) : null,
        orNull(() => api.get<{ agents: { id: string; name: string }[] }>('/api/agents')),
        admin ? orNull(() => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`)) : null,
        admin ? orNull(() => api.get<OrgInvitesResponse>(`/api/orgs/${org.id}/invites`)) : null,
      ]);
      const pending = invites?.invites.filter((i) => !i.expired).length ?? 0;
      return {
        devices: devices ? ownDevices(devices.devices, user.id).length : null,
        claudeConnected: claude ? claude.status.connected : null,
        agents: agents ? agents.agents.map((a) => ({ id: a.id, name: a.name })) : null,
        team: members ? members.members.length - 1 + pending : null,
      };
    },
  });
}
