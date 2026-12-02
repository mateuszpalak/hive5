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

/** GET /api/agents/runs/:id: the schema lives in @hive/contracts (PLQ-422) */
export type RunDetailResponse = AgentRunDetailResponse;

/** GET /api/agents/:id/usage: per day and per run (owner and admins) */
export interface AgentUsageResponse extends UsageReport {
  /** `private`: a run the viewer may not open (cost only, the prompt is withheld) */
  perRun: { runId: string; prompt: string; status: string; startedAt: string; trigger: string | null; private?: boolean; payer?: RunPayer; totals: UsageTotals }[];
}

/** GET /api/agents/runs/:id/usage */
export interface RunUsageResponse {
  totals: UsageTotals;
  turns: AgentTurnUsage[];
}

export type { AgentActivityRow, AgentRunWorkSummary, UsageTotals };

export type { ProviderAccountStatus, ProviderLimits, ProviderLoginStart };

/** Editable fields of the agent form. */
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
  /** v3 (PLAN §15.1 p.3c) "who may call me" */
  invocationPolicy: AgentInvocationPolicy;
  /** v3 (PLAN §15.1 p.4) guard hooks */
  guards: AgentGuardSettings;
  /** PLQ-433 "Plan first" default of the agent's runs */
  planFirst: boolean;
  /** PLQ-540 (D52): the model the agent reviews code with (null = its own model) */
  reviewModels: ReviewerSpec[] | null;
  /** PLQ-562 "Network access" */
  network: AgentNetworkSetting;
}
