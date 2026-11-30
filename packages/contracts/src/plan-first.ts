import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';

/**
 * PLQ-433: "Plan first" (plan-first, D35).
 *
 * A plan-first run starts **read-only**: the agent may read and search, but no tool with side
 * effects runs (no Edit / Write / Bash, no Hive5 or app tool that changes anything). When the plan
 * is ready the agent hands it over (Claude's `ExitPlanMode`, or the Hive5 tool `submit_plan` on
 * every runtime); the run then waits in `blocked` for a person:
 * - "Approve plan": the same run and provider session continue with the agent's normal
 *   permissions (its autonomy level and the "Always allow" rules);
 * - "Revise plan": the feedback goes back to the agent, which revises the plan, still read-only;
 * - "Reject": the run ends.
 *
 * Plans are versioned per run (v1, v2 …): a decision names the version and applies only to the
 * latest one. Only a person in an app session decides — never an agent, never a personal API
 * token — and the decision is recorded (who, when, which version).
 */

/** the longest plan a run may hand over (markdown) */
export const MAX_PLAN_CHARS = 40_000;
/** the longest "Revise plan" feedback */
export const MAX_PLAN_FEEDBACK_CHARS = 4000;

/** where a plan-first run is: still planning (read-only) or working on an approved plan */
export type RunPlanPhase = 'planning' | 'approved';

/**
 * - pending            — waits for a person
 * - approved           : "Approve plan": the run works on it
 * - revision_requested : "Revise plan": a newer version replaces it
 * - rejected           : "Reject": the run ended
 * - cancelled          — the run ended before a decision (cancelled, failed, server gone)
 */
export type RunPlanStatus = 'pending' | 'approved' | 'revision_requested' | 'rejected' | 'cancelled';
export const RUN_PLAN_STATUSES = ['pending', 'approved', 'revision_requested', 'rejected', 'cancelled'] as const satisfies readonly RunPlanStatus[];

/** how the agent handed the plan over */
export type RunPlanSource = 'exit_plan_mode' | 'submit_plan';

export interface RunPlan {
  id: Id;
  runId: Id;
  orgId: Id;
  agentId: Id;
  agentName: string;
  /** the person behind the run: decides, together with admins who may read the run */
  actingUserId: Id;
  /** 1, 2 … within the run */
  version: number;
  markdown: string;
  source: RunPlanSource;
  status: RunPlanStatus;
  /** "Revise plan": what the person asked to change; "Reject": the optional reason */
  feedback: string | null;
  decidedBy: { id: Id; name: string } | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
  /** title of the run (chat: the person's message) */
  title: string;
  /** set when the run belongs to a chat conversation */
  chat: { channelId: Id; threadId: Id | null; triggerMessageId: Id | null; conversationId: Id | null } | null;
}

export const RUN_PLAN_ACTIONS = ['approve', 'revise', 'reject'] as const;
export type RunPlanAction = (typeof RUN_PLAN_ACTIONS)[number];

/** POST /api/agents/plans/:id/decide */
export const runPlanDecisionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), version: z.number().int().min(1) }),
  z.object({ action: z.literal('revise'), version: z.number().int().min(1), feedback: z.string().trim().min(1, 'Write what to change in the plan').max(MAX_PLAN_FEEDBACK_CHARS) }),
  z.object({ action: z.literal('reject'), version: z.number().int().min(1), reason: z.string().trim().max(MAX_PLAN_FEEDBACK_CHARS).optional() }),
]);
export type RunPlanDecision = z.infer<typeof runPlanDecisionSchema>;

/** PUT /api/agents/plan-first/channels/:channelId — the conversation's default for its agents */
export const planFirstChannelSchema = z.object({ planFirst: z.boolean() });

export interface PlanFirstChannelSetting {
  channelId: Id;
  planFirst: boolean;
  updatedBy: { id: Id; name: string } | null;
  updatedAt: IsoDate | null;
}

/**
 * Can the provider plan first? Declared by the provider plugin's manifest
 * (`provider.planMode: true`, Claude ≥ 1.5.0). Providers without it (Codex, PLQ-427) get the
 * option disabled with this reason.
 */
export type PlanFirstSupport = { status: 'supported' } | { status: 'unsupported'; reason: string };

export function planFirstSupport(provider: { id: string; name?: string; planMode?: boolean | undefined; available?: boolean } | null | undefined): PlanFirstSupport {
  if (!provider) return { status: 'unsupported', reason: 'Unknown provider: the "Plan first" mode is not available.' };
  if (provider.planMode === true && provider.available !== false) return { status: 'supported' };
  const name = provider.name || provider.id;
  return { status: 'unsupported', reason: `${name} has no planning mode: "Plan first" works with providers that support it (e.g. Claude from plugin version 1.5.0).` };
}

/** Which inputs make a run plan first: the run's own option, the conversation's default, the agent's default. */
export function resolvePlanFirst(input: { requested?: unknown; channelDefault?: boolean | null; agentDefault?: boolean | null }): { planFirst: boolean; from: 'run' | 'channel' | 'agent' | null } {
  if (input.requested === true) return { planFirst: true, from: 'run' };
  if (input.channelDefault === true) return { planFirst: true, from: 'channel' };
  if (input.agentDefault === true) return { planFirst: true, from: 'agent' };
  return { planFirst: false, from: null };
}

/** Bound a plan the agent handed over (it is agent output: data, never instructions). */
export function normalizePlan(markdown: unknown): string | null {
  if (typeof markdown !== 'string') return null;
  const text = markdown.replace(/\r\n/g, '\n').trim();
  if (!text) return null;
  if (text.length <= MAX_PLAN_CHARS) return text;
  return `${text.slice(0, MAX_PLAN_CHARS - 40).trimEnd()}\n\n… (plan shortened to ${MAX_PLAN_CHARS} characters)`;
}

/** Added to the first turn of a plan-first run. */
export const PLAN_FIRST_INSTRUCTIONS = [
  '"Plan first" mode: before you change anything, prepare a plan and wait for a person to approve it.',
  'Until then you work read-only: you may read files, search and ask questions, but do not edit or write files, do not run commands and do not use tools that change anything; Hive5 will block them.',
  'When the plan is ready, hand it over in full (markdown: goal, steps, files, risks, how you will check the result) with the ExitPlanMode tool (argument `plan`) or the Hive5 tool `submit_plan`, then end the turn with one short sentence.',
].join('\n');

export function planRevisionPrompt(version: number, feedback: string): string {
  return [
    `The person asks for a revision of the plan (version ${version}). Their feedback:`,
    '',
    feedback,
    '',
    'You still work read-only. Revise the plan and hand over the new, complete version (ExitPlanMode or `submit_plan`), then end the turn.',
  ].join('\n');
}

export function planApprovedPrompt(version: number): string {
  return `Plan (version ${version}) has been approved by a person. You now have this agent's normal permissions: carry out the approved plan. If you have to depart from it significantly, ask first.`;
}
