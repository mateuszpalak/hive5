import { z } from 'zod';
import type { Id, IsoDate, JsonObject } from './primitives.ts';

export const A2A_TASK_STATES = ['submitted', 'working', 'input-required', 'auth-required', 'completed', 'canceled', 'failed', 'rejected', 'unknown'] as const;
export type A2ATaskState = (typeof A2A_TASK_STATES)[number];

export const A2A_TERMINAL_STATES: readonly A2ATaskState[] = ['completed', 'canceled', 'failed', 'rejected'];

export interface A2AAgentCardSummary {
  name: string;
  description: string;
  version: string;
  url: string;
  protocolVersion: string | null;
  provider: { organization: string; url?: string } | null;
  capabilities: { streaming: boolean; pushNotifications: boolean };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: { id: string; name: string; description: string; tags: string[]; examples?: string[] }[];
  iconUrl?: string | null;
}

export type RemoteAgentAuth = { kind: 'none' } | { kind: 'bearer'; configured: boolean } | { kind: 'api_key'; headerName: string; configured: boolean };

export type RemoteAgentStatus = 'ok' | 'unreachable' | 'auth_failed' | 'invalid_card';

export interface RemoteAgent {
  id: Id;
  orgId: Id;
  slug: string;
  name: string;
  cardUrl: string;
  card: A2AAgentCardSummary | null;
  auth: RemoteAgentAuth;
  enabled: boolean;
  status: RemoteAgentStatus;
  statusMessage: string | null;
  createdBy: Id;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  lastCheckedAt: IsoDate | null;
}

const slugSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Allowed: lowercase letters, digits and hyphens');

const remoteAgentAuthInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('bearer'), token: z.string().min(1).max(4000).optional() }),
  z.object({
    kind: z.literal('api_key'),
    headerName: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{1,80}$/),
    key: z.string().min(1).max(4000).optional(),
  }),
]);

export const createRemoteAgentBodySchema = z.object({
  cardUrl: z.string().trim().url('Enter the URL of the agent card').max(2000),
  name: z.string().trim().min(1).max(80).optional(),
  slug: slugSchema.optional(),
  auth: remoteAgentAuthInputSchema.default({ kind: 'none' }),
});
export type CreateRemoteAgentBody = z.input<typeof createRemoteAgentBodySchema>;

export const updateRemoteAgentBodySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
  auth: remoteAgentAuthInputSchema.optional(),
});

export interface RemoteAgentTask {
  id: Id;
  remoteAgentId: Id;
  orgId: Id;
  actingUserId: Id;
  taskId: string | null;
  contextId: string | null;
  state: A2ATaskState;
  input: string;
  output: string | null;
  artifacts: { name: string; mimeType: string; text?: string; url?: string }[];
  error: string | null;
  context: JsonObject;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface SendToRemoteAgentInput {
  remoteAgentId: Id;
  actingUserId: Id;
  text: string;
  contextId?: string | null;
  taskId?: string | null;
  context?: JsonObject;
  signal?: AbortSignal;
  onUpdate?: (update: { state: A2ATaskState; text?: string }) => void;
}

export const A2A_TOKEN_MAX_DAYS = 90;

export const createA2ATokenBodySchema = z.object({
  name: z.string().trim().min(1).max(80),
  expiresInDays: z.number().int().min(1).max(A2A_TOKEN_MAX_DAYS).optional(),
});
export type CreateA2ATokenBody = z.infer<typeof createA2ATokenBodySchema>;

export interface A2AToken {
  id: Id;
  agentId: Id;
  userId: Id;
  userName: string;
  name: string;
  createdAt: IsoDate;
  lastUsedAt: IsoDate | null;
  expiresAt: IsoDate;
}

export interface AgentA2AExposure {
  exposed: boolean;
  cardUrl: string | null;
  skills?: { id: string; name: string; description: string; tags: string[] }[];
}

export interface AdvertisedSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples?: string[];
}

export interface ExposedAgentView {
  agentId: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  published: boolean;
  cardPublic: boolean;
  customSkills: AdvertisedSkill[] | null;
  skills: AdvertisedSkill[];
  cardUrl: string;
  endpointUrl: string;
  updatedAt: IsoDate | null;
}

export interface RemoteAgentMentionable {
  id: Id;
  slug: string;
  name: string;
  description: string;
}
