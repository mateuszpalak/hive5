import { z } from 'zod';
import { EGRESS_DEFAULT_GROUPS, effectiveEgress, egressEntrySchema, type EffectiveEgress, type EgressOrgPolicy, type EgressProjectPolicy } from './egress.ts';

/**
 * PLQ-562: "Network access" of an agent, chosen when the agent is created or edited. It combines
 * with the org / project egress allowlist (PLQ-555, `effectiveEgress` in egress.ts) in one pure
 * function, `effectiveAgentEgress`, used by the server (what a run gets) and the UI (what the agent
 * and run pages show).
 *
 * | mode             | what the agent's runs reach |
 * |------------------|-----------------------------|
 * | `none`           | only its model provider's API (the CLI needs it to work) and the run's Hive5 tools |
 * | `allowlist`      | the effective org / project allowlist, as before (default) |
 * | `allowlist_plus` | the org / project allowlist plus the agent's own `extraDomains` |
 * | `full`           | no restriction |
 *
 * Narrowing is always allowed. Widening (`allowlist_plus` with extra domains, `full`) only when an
 * org admin permits it in Settings → Agent network (`agentExtraDomains`, `agentFullAccess`; both off
 * by default). The server refuses a widening setting the org does not permit when the agent is
 * saved, and a run applies the stricter result when the org setting changed later (`downgraded`).
 * D5, AGENTS.md "defaults never widen what an agent may do".
 */

export const AGENT_NETWORK_MODES = ['none', 'allowlist', 'allowlist_plus', 'full'] as const;
export type AgentNetworkMode = (typeof AGENT_NETWORK_MODES)[number];

/** most extra domains one agent may have */
export const AGENT_NETWORK_MAX_EXTRA = 50;

export const agentNetworkSettingSchema = z
  .object({
    mode: z.enum(AGENT_NETWORK_MODES),
    /** used only by `allowlist_plus`; dropped for the other modes */
    extraDomains: z
      .array(egressEntrySchema)
      .max(AGENT_NETWORK_MAX_EXTRA, `At most ${AGENT_NETWORK_MAX_EXTRA} extra domains`)
      .default([])
      .transform((list) => [...new Set(list)]),
  })
  .transform((s) => ({ mode: s.mode, extraDomains: s.mode === 'allowlist_plus' ? s.extraDomains : [] }));

/** `Agent.network`. Absent = `DEFAULT_AGENT_NETWORK`. */
export interface AgentNetworkSetting {
  mode: AgentNetworkMode;
  /** the agent's own domains on top of the org / project list (only with `allowlist_plus`) */
  extraDomains: string[];
}

export const DEFAULT_AGENT_NETWORK: AgentNetworkSetting = { mode: 'allowlist', extraDomains: [] };

/** what the org lets an agent widen (`EgressOrgPolicy.agentExtraDomains` / `agentFullAccess`) */
export type AgentNetworkPermissions = Pick<EgressOrgPolicy, 'agentExtraDomains' | 'agentFullAccess'>;

/** why a run got less than the agent asks for */
export type AgentNetworkDowngrade = 'extra_domains_not_permitted' | 'full_access_not_permitted';

/** A setting the org does not permit, or null when it may be saved. */
export function agentNetworkRefusal(setting: AgentNetworkSetting, org: Partial<AgentNetworkPermissions>): AgentNetworkDowngrade | null {
  if (setting.mode === 'full' && !org.agentFullAccess) return 'full_access_not_permitted';
  if (setting.mode === 'allowlist_plus' && setting.extraDomains.length > 0 && !org.agentExtraDomains) return 'extra_domains_not_permitted';
  return null;
}

/** The provider's API domains of the default list (`EGRESS_DEFAULT_GROUPS` with the provider's id), empty for an unknown provider. */
export function providerEgressDomains(provider: string): readonly string[] {
  return EGRESS_DEFAULT_GROUPS.find((g) => g.id === provider)?.domains ?? [];
}

/** What a run of this agent gets: `EffectiveEgress` plus how the agent's setting shaped it. */
export interface AgentEffectiveEgress extends EffectiveEgress {
  /** the agent's setting */
  requested: AgentNetworkMode;
  /** the mode the run gets (`allowlist` when the org does not permit the requested widening) */
  access: AgentNetworkMode;
  /** why `access` differs from `requested` */
  downgraded: AgentNetworkDowngrade | null;
  /** the agent's extra domains the run gets (already in `entries`) */
  extraDomains: string[];
}

/**
 * Combine the org policy (null = never saved: the default, PLQ-560), a project's override (null =
 * none) and the agent's setting (absent = `allowlist`). Pure.
 *
 * - `full` (permitted): not restricted, whatever the org and the project say.
 * - `allowlist`: `effectiveEgress(org, project)` unchanged.
 * - `allowlist_plus` (permitted): that list plus the agent's extra domains, when the list applies at
 *   all (an org and project without a restriction stay unrestricted).
 * - `none`: always restricted (`restrictedBy: 'agent'`, an explicit restriction): only the provider's
 *   API domains, and only those the org / project list keeps when it restricts the run. The run's
 *   Hive5 tools are added by the run itself (`egressNetworkPolicy`).
 * - not permitted (`full` / extra domains while the org does not allow them): `allowlist`.
 */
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

/**
 * PLQ-562: the network a run got, recorded when it starts (`agent_runs.network`) and shown on the
 * run page. `restricted: false` = direct network.
 */
export interface AgentRunNetwork {
  requested: AgentNetworkMode;
  access: AgentNetworkMode;
  restricted: boolean;
  /** allowed domain entries (defaults included) when restricted */
  entries: number;
  downgraded: AgentNetworkDowngrade | null;
  /**
   * D60 (b1, PLQ-577): an unattended start (schedule, webhook, event) on a device runs with the
   * network restriction whatever the agent's "Network access" says; an agent asking for `full`
   * (or an org without a restriction) gets the allowlist. Absent on runs before PLQ-577.
   */
  forced?: boolean;
}

/**
 * The record of what a run got. `forced` (D60, b1): the run was restricted because it started
 * unattended; a mode that would not restrict it (`full`, or a list the org does not enforce) is
 * recorded as the allowlist it really got.
 */
export function agentRunNetwork(eff: AgentEffectiveEgress, applied: boolean = eff.restricted, forced = false): AgentRunNetwork {
  if (forced && applied) {
    const access: AgentNetworkMode = eff.restricted && eff.access !== 'full' ? eff.access : 'allowlist';
    return { requested: eff.requested, access, restricted: true, entries: eff.entries.length, downgraded: eff.downgraded, forced: true };
  }
  return { requested: eff.requested, access: eff.access, restricted: applied, entries: applied ? eff.entries.length : 0, downgraded: eff.downgraded };
}
