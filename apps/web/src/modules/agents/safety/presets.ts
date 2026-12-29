import { DEFAULT_AGENT_CHAIN_LIMITS, DEFAULT_EGRESS_ORG_POLICY, type AgentChainLimits, type AgentNetworkPermissions } from '@hive/contracts';
import type { NetworkRestriction, OrgLevel } from './model';

export const PRESET_IDS = ['careful', 'balanced'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export interface SafetyPreset {
  level: OrgLevel;
  brake: AgentChainLimits;
  minimumRestriction: Exclude<NetworkRestriction, 'open'>;
  agentPermissions: AgentNetworkPermissions;
  independentReview: 'require' | 'leave';
}

export const SAFETY_PRESETS: Readonly<Record<PresetId, SafetyPreset>> = {
  careful: {
    level: 'ask',
    brake: { maxRuns: 3, maxFiveHourPercent: 10 },
    minimumRestriction: 'binding',
    agentPermissions: { agentExtraDomains: false, agentFullAccess: false },
    independentReview: 'require',
  },
  balanced: {
    level: 'auto',
    brake: DEFAULT_AGENT_CHAIN_LIMITS,
    minimumRestriction: 'default',
    agentPermissions: { agentExtraDomains: DEFAULT_EGRESS_ORG_POLICY.agentExtraDomains, agentFullAccess: DEFAULT_EGRESS_ORG_POLICY.agentFullAccess },
    independentReview: 'leave',
  },
};
