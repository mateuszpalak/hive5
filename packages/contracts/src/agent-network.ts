import { z } from 'zod';
import { EGRESS_DEFAULT_GROUPS, effectiveEgress, egressEntrySchema, type EffectiveEgress, type EgressOrgPolicy, type EgressProjectPolicy } from './egress.ts';

export const AGENT_NETWORK_MODES = ['none', 'allowlist', 'allowlist_plus', 'full'] as const;
export type AgentNetworkMode = (typeof AGENT_NETWORK_MODES)[number];

export const AGENT_NETWORK_MAX_EXTRA = 50;

export const agentNetworkSettingSchema = z
  .object({
    mode: z.enum(AGENT_NETWORK_MODES),
    extraDomains: z
      .array(egressEntrySchema)
      .max(AGENT_NETWORK_MAX_EXTRA, `At most ${AGENT_NETWORK_MAX_EXTRA} extra domains`)
      .default([])
      .transform((list) => [...new Set(list)]),
  })
  .transform((s) => ({ mode: s.mode, extraDomains: s.mode === 'allowlist_plus' ? s.extraDomains : [] }));

export interface AgentNetworkSetting {
  mode: AgentNetworkMode;
  extraDomains: string[];
}

export const DEFAULT_AGENT_NETWORK: AgentNetworkSetting = { mode: 'allowlist', extraDomains: [] };

export type AgentNetworkPermissions = Pick<EgressOrgPolicy, 'agentExtraDomains' | 'agentFullAccess'>;

export type AgentNetworkDowngrade = 'extra_domains_not_permitted' | 'full_access_not_permitted';

export function agentNetworkRefusal(setting: AgentNetworkSetting, org: Partial<AgentNetworkPermissions>): AgentNetworkDowngrade | null {
  if (setting.mode === 'full' && !org.agentFullAccess) return 'full_access_not_permitted';
  if (setting.mode === 'allowlist_plus' && setting.extraDomains.length > 0 && !org.agentExtraDomains) return 'extra_domains_not_permitted';
  return null;
}

export function providerEgressDomains(provider: string): readonly string[] {
  return EGRESS_DEFAULT_GROUPS.find((g) => g.id === provider)?.domains ?? [];
}

export interface AgentEffectiveEgress extends EffectiveEgress {
  requested: AgentNetworkMode;
  access: AgentNetworkMode;
  downgraded: AgentNetworkDowngrade | null;
  extraDomains: string[];
}

export function effectiveAgentEgress(
  org: (Pick<EgressOrgPolicy, 'enforced' | 'includeDefaults' | 'allow'> & Partial<AgentNetworkPermissions>) | null,
  project: EgressProjectPolicy | null,
  agent: { provider: string; network?: AgentNetworkSetting | null | undefined },
): AgentEffectiveEgress {
  const base = effectiveEgress(org, project);
  const requested = agent.network?.mode ?? 'allowlist';
  const refusal = agent.network ? agentNetworkRefusal(agent.network, org ?? {}) : null;
  const access: AgentNetworkMode = refusal ? 'allowlist' : requested;
  const result = (eff: EffectiveEgress, extraDomains: string[] = []): AgentEffectiveEgress => ({ ...eff, requested, access, downgraded: refusal, extraDomains });
  switch (access) {
    case 'full':
      return result({ ...base, restricted: false, restrictedBy: null });
    case 'allowlist_plus': {
      if (!base.restricted) return result(base);
      const extra = (agent.network?.extraDomains ?? []).filter((e) => !base.entries.includes(e));
      return result({ ...base, entries: [...base.entries, ...extra], allow: [...base.allow, ...extra] }, extra);
    }
    case 'none': {
      const provider = providerEgressDomains(agent.provider);
      const entries = base.restricted ? provider.filter((d) => base.entries.includes(d)) : [...provider];
      return result({ ...base, restricted: true, restrictedBy: 'agent', entries, includeDefaults: false, allow: entries });
    }
    default:
      return result(base);
  }
}

export interface AgentRunNetwork {
  requested: AgentNetworkMode;
  access: AgentNetworkMode;
  restricted: boolean;
  entries: number;
  downgraded: AgentNetworkDowngrade | null;
  forced?: boolean;
}

export function agentRunNetwork(eff: AgentEffectiveEgress, applied: boolean = eff.restricted, forced = false): AgentRunNetwork {
  if (forced && applied) {
    const access: AgentNetworkMode = eff.restricted && eff.access !== 'full' ? eff.access : 'allowlist';
    return { requested: eff.requested, access, restricted: true, entries: eff.entries.length, downgraded: eff.downgraded, forced: true };
  }
  return { requested: eff.requested, access: eff.access, restricted: applied, entries: applied ? eff.entries.length : 0, downgraded: eff.downgraded };
}
