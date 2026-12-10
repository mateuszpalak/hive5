import { z } from 'zod';
import type { Agent, AgentRunHandle, AgentsService, AgentStatus, Id, JsonObject } from '@hive/contracts';

import { AUTONOMY_LEVELS, agentGuardSettingsSchema, longFlowSettingsSchema, agentNetworkSettingSchema, agentInvocationPolicySchema, reviewerSpecsSchema, type AgentDetails } from '@hive/contracts';
import type { AgentsUsageService } from '@hive/contracts';

export type { AgentDetails, AgentRunDetails, PersistedRunEvent, AgentApproval, ProviderModel, ProviderInfo } from '@hive/contracts';

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const RUNNER_SERVER = 'server';
/** D60: the payer's own devices (preferred first, then any online one) */
export const RUNNER_MY_DEVICE = 'my-device';

export type { AgentApprovalStatus as ApprovalStatus } from '@hive/contracts';

/** Full service (other modules see the base `AgentsService`; extras are duck-typed by callers). */
export interface AgentsServiceImpl extends AgentsService {
  getAgentDetails(agentId: Id, viewerId?: Id): Promise<AgentDetails | null>;
  createAgent(orgId: Id, input: AgentInput, actingUserId: Id | null, source?: AgentCreateSource): Promise<AgentDetails>;
  updateAgent(agentId: Id, patch: AgentPatch, actingUserId?: Id | null): Promise<AgentDetails>;
  /** create/update an agent from a marketplace manifest (`kind: agent`) */
  installFromManifest(input: { orgId: Id; manifest: JsonObject; dir?: string | null; actingUserId: Id | null }): Promise<AgentDetails>;
  cancelRun(runId: Id, reason?: string): Promise<void>;
  getHandle(runId: Id): AgentRunHandle | null;
  usage: AgentsUsageService;
}

const trimmed = (max: number) => z.string().trim().max(max);

export const knowledgeScopeSchema = z.union([z.object({ kind: z.literal('org') }), z.object({ kind: z.literal('project'), projectId: z.string().uuid() })]);

export const permissionModeSchema = z.enum(['read_only', 'ask_first', 'full']);

export const runnerTargetSchema = z
  .string()
  .trim()
  .regex(/^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/, 'runner: server, my-device or device:<id>');

/** Agent fields without defaults: shared by create (defaults applied) and PATCH (no defaults). */
const agentFields = {
  name: trimmed(80).min(1, 'Give the agent a name'),
  avatar: z.string().trim().max(2000).nullable(),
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
  /** PLQ-540 / PLQ-541 (D52): up to 3 reviewer models; null = the agent's own model */
  reviewModels: reviewerSpecsSchema.nullable(),
  /** PLQ-562: "Network access" (widening only within what the org permits; checked by the service) */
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
  provider: agentFields.provider.default('claude'),
  skills: agentFields.skills.default([]),
  apps: agentFields.apps.default([]),
  permissions: agentFields.permissions.default('ask_first'),
  knowledgeScope: agentFields.knowledgeScope.default({ kind: 'org' }),
  // D60 (PLQ-573, d1): a new agent names no device; each run goes to its payer's own devices
  runnerTarget: agentFields.runnerTarget.default(RUNNER_MY_DEVICE),
  invocationPolicy: agentInvocationPolicySchema.optional(),
  guards: agentGuardSettingsSchema.optional(),
  /** PLQ-433: runs start read-only and wait for a human-approved plan */
  planFirst: z.boolean().default(false),
  reviewModels: agentFields.reviewModels.optional(),
  network: agentFields.network.optional(),
});
export type AgentInput = z.input<typeof agentInputSchema>;
export type AgentInputParsed = z.output<typeof agentInputSchema>;

/**
 * PLQ-629: POST /api/agents extras of the "New agent" dialog. `template` = the catalog agent the new
 * one is made from (kept as its `sourceSlug`); a second agent from the same template needs `copy: true`.
 */
export const agentCreateExtrasSchema = z.object({
  template: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,79}$/)
    .optional(),
  copy: z.boolean().optional(),
});

/** Where a new agent comes from (`copy`: a second agent from the same template on purpose). */
export interface AgentCreateSource {
  source: Agent['source'];
  sourceSlug?: string | null;
  version?: string;
  copy?: boolean;
}

/**
 * PATCH body: built from the fields WITHOUT defaults: in Zod 4 `.default()` inside `.partial()`
 * still fills the default, so `agentInputSchema.partial()` would reset every omitted field.
 */
export const agentPatchSchema = z
  .object(agentFields)
  .partial()
  .extend({
    version: z.string().trim().max(40).optional(),
    // v3 (PLAN §15.1 p.3, p.4): owner / admin only (checked by the route)
    ownerId: z.string().uuid().optional(),
    invocationPolicy: agentInvocationPolicySchema.optional(),
    guards: agentGuardSettingsSchema.optional(),
    /** false = `!on`, true = `!off` */
    disabled: z.boolean().optional(),
    /** PLQ-433 "Plan first" default of the agent's runs */
    planFirst: z.boolean().optional(),
  });
export type AgentPatch = z.input<typeof agentPatchSchema>;

export const startRunBodySchema = z.object({
  prompt: z.string().trim().min(1, 'Write an instruction for the agent').max(100_000),
  projectId: z.string().uuid().optional(),
  taskId: z.string().uuid().optional(),
  model: z.string().trim().max(80).optional(),
  /** continue the conversation of a previous run (same agent + user) */
  conversationKey: z.string().trim().max(200).optional(),
  /** where this run executes (overrides the agent's default runner) */
  runnerTarget: runnerTargetSchema.optional(),
  /** PLQ-433: this run plans first (read-only until a person approves the plan) */
  planFirst: z.boolean().optional(),
  /** PLQ-430: the autonomy level of this one run (the person starting it sets it for themselves) */
  autonomyLevel: z.enum(AUTONOMY_LEVELS).optional(),
  /** PLQ-453 (D36): the repository the run works in (a repository of the run's project) */
  repoId: z.string().uuid().optional(),
  /** PLQ-561 (D57): "Decide and report" for this run (budget required); absent = `ask` */
  longFlow: longFlowSettingsSchema.optional(),
  /** PLQ-617 (D67 b1): "Wait for me" after the run ends (the start bar's switch; absent = ends by itself) */
  waitForMe: z.boolean().optional(),
});

/** PLQ-428 "Always allow…": the proposal picked on the card (recomputed and checked by the server) */
export const ruleChoiceSchema = z.object({
  key: z.string().min(3).max(2100),
  scope: z.enum(['agent', 'project']),
  /** admins: the rule applies to everyone's runs, not only the approval's acting user */
  forEveryone: z.boolean().optional(),
});
export type RuleChoice = z.infer<typeof ruleChoiceSchema>;

export const decideApprovalBodySchema = z.object({
  decision: z.enum(['approve', 'reject']),
  /** approve and create a permission rule from this approval (decision must be `approve`) */
  rule: ruleChoiceSchema.optional(),
  comment: z.string().trim().max(4000).optional(),
  /** reject with a comment: keep it as a lesson in memory (default true; lessons.ts) */
  lesson: z.boolean().optional(),
});

export const loginCompleteBodySchema = z.object({
  loginId: z.string().min(1).max(200),
  code: z.string().min(1).max(4096),
});

export type { AgentStatus };
