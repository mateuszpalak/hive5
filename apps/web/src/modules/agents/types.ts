import type {
  AgentRunDetailResponse,
  Agent,
  AgentActivityRow,
  AgentRunWorkSummary,
  AgentGuardSettings,
  AgentNetworkSetting,
  AgentInvocationPolicy,
  AgentTurnUsage,
  RunPayer,
  ProviderAccountStatus,
  ProviderInfo,
  ProviderLimits,
  ProviderLoginStart,
  ReviewerSpec,
  UsageReport,
  UsageTotals,
} from '@hive/contracts';

export type { AgentDetails, AgentRunDetails, PersistedRunEvent, AgentApproval, ProviderInfo } from '@hive/contracts';

export interface PickerOption {
  slug: string;
  name: string;
  description: string;
  icon: string | null;
  installed: boolean;
  version: string | null;
}

export interface AgentOptionsResponse {
  skills: PickerOption[];
  apps: PickerOption[];
  providers: ProviderInfo[];
}

export type RunDetailResponse = AgentRunDetailResponse;

export interface AgentUsageResponse extends UsageReport {
  perRun: { runId: string; prompt: string; status: string; startedAt: string; trigger: string | null; private?: boolean; payer?: RunPayer; totals: UsageTotals }[];
}

export interface RunUsageResponse {
  totals: UsageTotals;
  turns: AgentTurnUsage[];
}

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
