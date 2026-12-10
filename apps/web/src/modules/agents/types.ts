import type {
  AgentRunDetailResponse,
  Agent,
  AgentActivityRow,
  AgentRunWorkSummary,
  AgentGuardSettings,
  AgentNetworkSetting,
  AgentInvocationPolicy,
  ProviderAccountStatus,
  ProviderLimits,
  ProviderLoginStart,
  ReviewerSpec,
  UsageTotals,
} from '@hive/contracts';

export type { AgentDetails, AgentRunDetails, PersistedRunEvent, AgentApproval, ProviderInfo, PickerOption, AgentOptionsResponse, AgentUsageResponse, RunUsageResponse } from '@hive/contracts';

export type RunDetailResponse = AgentRunDetailResponse;

export type { AgentActivityRow, AgentRunWorkSummary, UsageTotals };

export type { ProviderAccountStatus, ProviderLimits, ProviderLoginStart };

export interface AgentFormValues {
  name: string;
  avatar: string;
  role: string;
  description: string;
  persona: string;
  traits: string[];
  instructions: string;
  model: string;
  provider: string;
  skills: string[];
  apps: string[];
  permissions: Agent['permissions'];
  knowledgeScope: Agent['knowledgeScope'];
  runnerTarget: string;
  invocationPolicy: AgentInvocationPolicy;
  guards: AgentGuardSettings;
  planFirst: boolean;
  reviewModels: ReviewerSpec[] | null;
  network: AgentNetworkSetting;
}
