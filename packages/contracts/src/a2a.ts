import { z } from 'zod';
import type { Id, IsoDate, JsonObject } from './domain.ts';

/**
 * A2A — Agent2Agent protocol (v2, PLAN §10 "A2A — kolejna iteracja"). Two directions:
 *
 *  1. Remote agents: an org registers an external A2A agent by its Agent Card URL. It shows up in
 *     the agents list (provider `a2a`), can be mentioned in chat, used in workflow agent steps and
 *     delegated to by Hive5 agents (`delegate_to_remote_agent` tool).
 *  2. Exposed agents: a Hive5 agent marked `exposed` is published at
 *     `/a2a/<orgSlug>/<agentSlug>` with its card at `/.well-known/agent-card.json` under that path,
 *     authenticated with a personal API token (Bearer).
 *
 * Server code uses the official SDK `@a2a-js/sdk`; these are the Hive-side wire types.
 */

/** A2A task states (protocol `TaskState`, kebab-case as on the wire). */
export const A2A_TASK_STATES = [
  'submitted',
  'working',
  'input-required',
  'auth-required',
  'completed',
  'canceled',
  'failed',
  'rejected',
  'unknown',
] as const;
export type A2ATaskState = (typeof A2A_TASK_STATES)[number];

export const A2A_TERMINAL_STATES: readonly A2ATaskState[] = ['completed', 'canceled', 'failed', 'rejected'];

/** Subset of the Agent Card Hive5 stores and shows. */
export interface A2AAgentCardSummary {
  name: string;
  description: string;
  version: string;
  /** primary endpoint URL from the card */
  url: string;
  protocolVersion: string | null;
  provider: { organization: string; url?: string } | null;
  capabilities: { streaming: boolean; pushNotifications: boolean };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: { id: string; name: string; description: string; tags: string[]; examples?: string[] }[];
  iconUrl?: string | null;
}

export type RemoteAgentAuth =
  | { kind: 'none' }
  /** secret stored encrypted server side; never returned */
  | { kind: 'bearer'; configured: boolean }
  | { kind: 'api_key'; headerName: string; configured: boolean };

export type RemoteAgentStatus = 'ok' | 'unreachable' | 'auth_failed' | 'invalid_card';

export interface RemoteAgent {
  id: Id;
  orgId: Id;
  /** unique per org; used for @mentions together with the name */
  slug: string;
  name: string;
  /** Agent Card URL as entered (…/.well-known/agent-card.json or the base URL) */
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
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Dozwolone: małe litery, cyfry i myślniki');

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
  cardUrl: z.string().trim().url('Podaj adres URL karty agenta').max(2000),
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

/** One conversation turn with a remote agent (mirrors an A2A Task). */
export interface RemoteAgentTask {
  id: Id;
  remoteAgentId: Id;
  orgId: Id;
  actingUserId: Id;
  /** A2A task / context ids on the remote side */
  taskId: string | null;
  contextId: string | null;
  state: A2ATaskState;
  input: string;
  /** concatenated text parts of the final message / artifacts */
  output: string | null;
  artifacts: { name: string; mimeType: string; text?: string; url?: string }[];
  error: string | null;
  /** Hive5 context the task was started from (chat, workflow step, agent delegation) */
  context: JsonObject;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface SendToRemoteAgentInput {
  remoteAgentId: Id;
  actingUserId: Id;
  text: string;
  /** continue a remote conversation */
  contextId?: string | null;
  /** answer a task that is `input-required` */
  taskId?: string | null;
  context?: JsonObject;
  signal?: AbortSignal;
  /** streaming updates (status text / partial artifacts) */
  onUpdate?: (update: { state: A2ATaskState; text?: string }) => void;
}

/** Settings of a Hive5 agent published over A2A (agents module, `agent.a2a`). */
export interface AgentA2AExposure {
  exposed: boolean;
  /** absolute card URL when exposed */
  cardUrl: string | null;
  /** skills advertised in the card (default: from the agent's skills) */
  skills?: { id: string; name: string; description: string; tags: string[] }[];
}

/** Skill advertised in a published Agent Card. */
export interface AdvertisedSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples?: string[];
}

/**
 * A Hive5 agent as shown in Ustawienia → Agenci A2A. `published` = an enabled exposure; URLs are
 * always computed so the UI can show them up front.
 */
export interface ExposedAgentView {
  agentId: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  published: boolean;
  cardPublic: boolean;
  /** skills override (null = derived from the agent) */
  customSkills: AdvertisedSkill[] | null;
  /** skills the card advertises */
  skills: AdvertisedSkill[];
  cardUrl: string;
  endpointUrl: string;
  updatedAt: IsoDate | null;
}

/** Remote agent offered in chat @-mention autocomplete and workflow pickers (`GET /api/a2a/mentionables`). */
export interface RemoteAgentMentionable {
  id: Id;
  slug: string;
  name: string;
  description: string;
}
