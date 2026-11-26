import type {
  Agent,
  AgentApproval,
  AgentDetails,
  AgentRunDetails,
  PersistedRunEvent,
  ProviderAccountStatus,
  ProviderInfo,
  ProviderLimits,
  ProviderLoginStart,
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

export interface RunDetailResponse {
  run: AgentRunDetails;
  agent: AgentDetails | null;
  events: PersistedRunEvent[];
  approvals: AgentApproval[];
  live: boolean;
}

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
}
