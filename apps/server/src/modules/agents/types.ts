import { z } from 'zod';
import type { Agent, AgentRunHandle, AgentsService, AgentStatus, Id, JsonObject } from '@hive/contracts';

import {
  AUTONOMY_LEVELS,
  DEFAULT_PROVIDER,
  agentGuardSettingsSchema,
  longFlowSettingsSchema,
  agentNetworkSettingSchema,
  agentInvocationPolicySchema,
  reviewerSpecsSchema,
  type AgentDetails,
} from '@hive/contracts';

export type { AgentDetails, AgentRunDetails, PersistedRunEvent, AgentApproval, ProviderModel, ProviderInfo } from '@hive/contracts';

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const RUNNER_SERVER = 'server';
export const RUNNER_MY_DEVICE = 'my-device';

export type { AgentApprovalStatus as ApprovalStatus } from '@hive/contracts';

export interface AgentsServiceImpl extends AgentsService {
  getAgentDetails(agentId: Id, viewerId?: Id): Promise<AgentDetails | null>;
  createAgent(orgId: Id, input: AgentInput, actingUserId: Id | null, source?: AgentCreateSource): Promise<AgentDetails>;
  updateAgent(agentId: Id, patch: AgentPatch, actingUserId?: Id | null): Promise<AgentDetails>;
  installFromManifest(input: { orgId: Id; manifest: JsonObject; dir?: string | null; actingUserId: Id | null }): Promise<AgentDetails>;
  getHandle(runId: Id): AgentRunHandle | null;
}

const trimmed = (max: number) => z.string().trim().max(max);

export const knowledgeScopeSchema = z.union([z.object({ kind: z.literal('org') }), z.object({ kind: z.literal('project'), projectId: z.string().uuid() })]);

export const permissionModeSchema = z.enum(['read_only', 'ask_first', 'full']);

export const runnerTargetSchema = z
  .string()
  .trim()
  .regex(/^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/, 'runner: server, my-device or device:<id>');

export const AVATAR_MAX_LENGTH = 16_000;
const UPLOADED_AVATAR_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;

const agentFields = {
  name: trimmed(80).min(1, 'Give the agent a name'),
  avatar: z
    .string()
    .trim()
    .max(AVATAR_MAX_LENGTH)
    .refine((v) => !v.startsWith('data:') || UPLOADED_AVATAR_RE.test(v), 'avatar: an uploaded image must be a PNG, JPEG or WebP data URL')
    .refine((v) => v.startsWith('data:') || v.length <= 2000, 'avatar: at most 2000 characters')
    .nullable(),
  role: trimmed(200),
  description: trimmed(2000),
  persona: trimmed(4000),
  traits: z.array(trimmed(40).min(1)).max(20),
  instructions: z.string().max(50_000),
  model: trimmed(80).min(1),
  provider: z.string().trim().regex(SLUG_RE),
  skills: z.array(z.string().trim().regex(SLUG_RE)).max(50),
  apps: z.array(z.string().trim().regex(SLUG_RE)).max(30),
  permissions: permissionModeSchema,
  knowledgeScope: knowledgeScopeSchema,
  runnerTarget: runnerTargetSchema,
  reviewModels: reviewerSpecsSchema.nullable(),
  network: agentNetworkSettingSchema,
};

export const agentInputSchema = z.object({
  name: agentFields.name,
  slug: z.string().trim().regex(SLUG_RE, 'slug: lowercase letters, digits and hyphens').optional(),
  avatar: agentFields.avatar.optional(),
  role: agentFields.role.default(''),
  description: agentFields.description.default(''),
  persona: agentFields.persona.default(''),
  traits: agentFields.traits.default([]),
  instructions: agentFields.instructions.default(''),
  model: agentFields.model.default('sonnet'),
  provider: agentFields.provider.default(DEFAULT_PROVIDER),
  skills: agentFields.skills.default([]),
  apps: agentFields.apps.default([]),
  permissions: agentFields.permissions.default('ask_first'),
  knowledgeScope: agentFields.knowledgeScope.default({ kind: 'org' }),
  runnerTarget: agentFields.runnerTarget.default(RUNNER_MY_DEVICE),
  invocationPolicy: agentInvocationPolicySchema.optional(),
  guards: agentGuardSettingsSchema.optional(),
  planFirst: z.boolean().default(false),
  reviewModels: agentFields.reviewModels.optional(),
  network: agentFields.network.optional(),
});
export type AgentInput = z.input<typeof agentInputSchema>;
export type AgentInputParsed = z.output<typeof agentInputSchema>;

export const agentCreateExtrasSchema = z.object({
  template: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,79}$/)
    .optional(),
  copy: z.boolean().optional(),
});

export interface AgentCreateSource {
  source: Agent['source'];
  sourceSlug?: string | null;
  version?: string;
  copy?: boolean;
}

export const agentPatchSchema = z
  .object(agentFields)
  .partial()
  .extend({
    version: z.string().trim().max(40).optional(),
    ownerId: z.string().uuid().optional(),
    invocationPolicy: agentInvocationPolicySchema.optional(),
    guards: agentGuardSettingsSchema.optional(),
    disabled: z.boolean().optional(),
    planFirst: z.boolean().optional(),
  });
export type AgentPatch = z.input<typeof agentPatchSchema>;

export const startRunBodySchema = z.object({
  prompt: z.string().trim().min(1, 'Write an instruction for the agent').max(100_000),
  projectId: z.string().uuid().optional(),
  taskId: z.string().uuid().optional(),
  model: z.string().trim().max(80).optional(),
  conversationKey: z.string().trim().max(200).optional(),
  runnerTarget: runnerTargetSchema.optional(),
  planFirst: z.boolean().optional(),
  autonomyLevel: z.enum(AUTONOMY_LEVELS).optional(),
  repoId: z.string().uuid().optional(),
  longFlow: longFlowSettingsSchema.optional(),
  waitForMe: z.boolean().optional(),
});

export const ruleChoiceSchema = z.object({
  key: z.string().min(3).max(2100),
  scope: z.enum(['agent', 'project']),
  forEveryone: z.boolean().optional(),
});
export type RuleChoice = z.infer<typeof ruleChoiceSchema>;

export const decideApprovalBodySchema = z.object({
  decision: z.enum(['approve', 'reject']),
  rule: ruleChoiceSchema.optional(),
  comment: z.string().trim().max(4000).optional(),
  lesson: z.boolean().optional(),
});

export const loginCompleteBodySchema = z.object({
  loginId: z.string().min(1).max(200),
  code: z.string().min(1).max(4096),
});

export type { AgentStatus };
