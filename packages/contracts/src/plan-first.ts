import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';

export const MAX_PLAN_CHARS = 40_000;
export const MAX_PLAN_FEEDBACK_CHARS = 4000;

export type RunPlanPhase = 'planning' | 'approved';

export type RunPlanStatus = 'pending' | 'approved' | 'revision_requested' | 'rejected' | 'cancelled';
export const RUN_PLAN_STATUSES = ['pending', 'approved', 'revision_requested', 'rejected', 'cancelled'] as const satisfies readonly RunPlanStatus[];

export type RunPlanSource = 'exit_plan_mode' | 'submit_plan';

export interface RunPlan {
  id: Id;
  runId: Id;
  orgId: Id;
  agentId: Id;
  agentName: string;
  actingUserId: Id;
  version: number;
  markdown: string;
  source: RunPlanSource;
  status: RunPlanStatus;
  feedback: string | null;
  decidedBy: { id: Id; name: string } | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
  title: string;
  chat: { channelId: Id; threadId: Id | null; triggerMessageId: Id | null; conversationId: Id | null } | null;
}

export const RUN_PLAN_ACTIONS = ['approve', 'revise', 'reject'] as const;
export type RunPlanAction = (typeof RUN_PLAN_ACTIONS)[number];

export const runPlanDecisionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), version: z.number().int().min(1) }),
  z.object({ action: z.literal('revise'), version: z.number().int().min(1), feedback: z.string().trim().min(1, 'Write what to change in the plan').max(MAX_PLAN_FEEDBACK_CHARS) }),
  z.object({ action: z.literal('reject'), version: z.number().int().min(1), reason: z.string().trim().max(MAX_PLAN_FEEDBACK_CHARS).optional() }),
]);
export type RunPlanDecision = z.infer<typeof runPlanDecisionSchema>;

export const planFirstChannelSchema = z.object({ planFirst: z.boolean() });

export interface PlanFirstChannelSetting {
  channelId: Id;
  planFirst: boolean;
  updatedBy: { id: Id; name: string } | null;
  updatedAt: IsoDate | null;
}

export type PlanFirstSupport = { status: 'supported' } | { status: 'unsupported'; reason: string };

export function planFirstSupport(provider: { id: string; name?: string; planMode?: boolean | undefined; available?: boolean } | null | undefined): PlanFirstSupport {
  if (!provider) return { status: 'unsupported', reason: 'Unknown provider: the "Plan first" mode is not available.' };
  if (provider.planMode === true && provider.available !== false) return { status: 'supported' };
  const name = provider.name || provider.id;
  return { status: 'unsupported', reason: `${name} has no planning mode: "Plan first" works with providers that support it (e.g. Claude).` };
}

export function resolvePlanFirst(input: { requested?: unknown; channelDefault?: boolean | null; agentDefault?: boolean | null }): { planFirst: boolean; from: 'run' | 'channel' | 'agent' | null } {
  if (input.requested === true) return { planFirst: true, from: 'run' };
  if (input.channelDefault === true) return { planFirst: true, from: 'channel' };
  if (input.agentDefault === true) return { planFirst: true, from: 'agent' };
  return { planFirst: false, from: null };
}

export function normalizePlan(markdown: unknown): string | null {
  if (typeof markdown !== 'string') return null;
  const text = markdown.replace(/\r\n/g, '\n').trim();
  if (!text) return null;
  if (text.length <= MAX_PLAN_CHARS) return text;
  return `${text.slice(0, MAX_PLAN_CHARS - 40).trimEnd()}\n\n… (plan shortened to ${MAX_PLAN_CHARS} characters)`;
}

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
