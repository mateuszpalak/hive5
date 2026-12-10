import type { ReviewerSpec } from './code-review.ts';
import type { AgentStatusLine } from './statuses.ts';
import type { AgentNetworkSetting } from './agent-network.ts';
import type { Id, IsoDate } from './primitives.ts';

export type AgentStatus = 'working' | 'blocked' | 'done' | 'idle';
export type AgentPermissionMode = 'read_only' | 'ask_first' | 'full';
export type KnowledgeScopeRef = { kind: 'org' } | { kind: 'project'; projectId: Id };

export interface Agent {
  id: Id;
  orgId: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  description: string;
  persona: string;
  instructions: string;
  model: string;
  provider: string;
  skills: string[];
  apps: string[];
  permissions: AgentPermissionMode;
  knowledgeScope: KnowledgeScopeRef;
  authorId: Id | null;
  version: string;
  source: 'marketplace' | 'custom';
  status: AgentStatus;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  ownerId?: Id | null;
  invocationPolicy?: AgentInvocationPolicy;
  disabledAt?: IsoDate | null;
  statusLine?: AgentStatusLine | null;
  planFirst?: boolean;
  reviewModels?: ReviewerSpec[] | null;
  network?: AgentNetworkSetting;
}

export type AgentInvocationMode = 'owner' | 'allowlist' | 'channel_members' | 'nobody';
export const AGENT_INVOCATION_MODES = ['owner', 'allowlist', 'channel_members', 'nobody'] as const satisfies readonly AgentInvocationMode[];

export interface AgentInvocationPolicy {
  mode: AgentInvocationMode;
  allowlist: Id[];
}

export const DEFAULT_AGENT_INVOCATION_POLICY: AgentInvocationPolicy = { mode: 'channel_members', allowlist: [] };
