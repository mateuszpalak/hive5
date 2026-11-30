import { z } from 'zod';
import type { Id, IsoDate, UserSettings } from './domain.ts';

/**
 * Agents learn from people:
 *  - reply style per person ("Simple / Technical", `UserSettings.agentReplyStyle`), added to the
 *    system prompt of every run that person triggers;
 *  - private 👍 / 👎 on an agent reply; a 👎 with reasons or a comment becomes a lesson in the
 *    agent's memory (owner → shared at once, anyone else → a suggestion the owner accepts);
 *  - the agent proposes a change to its own instructions; the owner (or an admin) accepts a diff.
 */

// ---- reply style ----------------------------------------------------------------------------

export type AgentReplyStyle = 'simple' | 'technical';
export const AGENT_REPLY_STYLES = ['simple', 'technical'] as const satisfies readonly AgentReplyStyle[];

export const AGENT_REPLY_STYLE_LABELS: Record<AgentReplyStyle, string> = {
  simple: 'Prosto',
  technical: 'Technicznie',
};

export const AGENT_REPLY_STYLE_HINTS: Record<AgentReplyStyle, string> = {
  simple: 'Short and in plain language, without jargon, file paths or tool names.',
  technical: 'With details: file names, commands, code and the reasons for decisions.',
};

/** the line added to the system prompt of runs triggered by the person */
export const AGENT_REPLY_STYLE_PROMPT: Record<AgentReplyStyle, string> = {
  simple: 'Reply simply, without jargon: in plain language, briefly, with the conclusion first. Do not mention tool names, file paths or commands unless this person asks for them.',
  technical: 'Reply technically, with details: give file names, commands, code snippets, the tools used and the reasons for decisions.',
};

/** the person's reply style; anything else stored in settings counts as "not set" */
export function agentReplyStyleOf(settings: Pick<UserSettings, 'agentReplyStyle'> | null | undefined): AgentReplyStyle | null {
  const v = settings?.agentReplyStyle;
  return v === 'simple' || v === 'technical' ? v : null;
}

// ---- feedback on agent replies --------------------------------------------------------------

export type AgentFeedbackRating = 'up' | 'down';

export type AgentFeedbackReason = 'too_long' | 'wrong' | 'off_topic' | 'tone' | 'too_shallow';
export const AGENT_FEEDBACK_REASONS = ['too_long', 'wrong', 'off_topic', 'tone', 'too_shallow'] as const satisfies readonly AgentFeedbackReason[];

export const AGENT_FEEDBACK_REASON_LABELS: Record<AgentFeedbackReason, string> = {
  too_long: 'Too long',
  wrong: 'Not true',
  off_topic: 'Off topic',
  tone: 'Wrong tone',
  too_shallow: 'Not specific enough',
};

/** how a reason reads inside the lesson the agent gets */
export const AGENT_FEEDBACK_REASON_LESSONS: Record<AgentFeedbackReason, string> = {
  too_long: 'the reply was too long: write shorter',
  wrong: 'the reply contained something untrue: check the facts before you reply',
  off_topic: 'the reply did not stick to the question',
  tone: 'the tone of the reply did not fit',
  too_shallow: 'the reply lacked specifics',
};

/** tags of lessons in the agent's memory */
export const LESSON_TAG = 'lekcja';
/** a lesson from someone other than the owner, waiting for the owner ("Share with the team" accepts it) */
export const LESSON_SUGGESTION_TAG = 'sugestia';

/** PUT /api/agents/feedback */
export const agentFeedbackBodySchema = z.object({
  messageId: z.string().uuid(),
  rating: z.enum(['up', 'down']),
  reasons: z.array(z.enum(AGENT_FEEDBACK_REASONS)).max(AGENT_FEEDBACK_REASONS.length).default([]),
  comment: z.string().trim().max(2000).default(''),
});
export type AgentFeedbackBody = z.input<typeof agentFeedbackBodySchema>;

/** what happened to the lesson written from a 👎 */
export type AgentLessonState = 'shared' | 'suggested' | null;

export interface AgentFeedbackResult {
  rating: AgentFeedbackRating;
  lesson: AgentLessonState;
  /** id of the memory entry with the lesson */
  memoryId: Id | null;
}

/** one rating, as the agent's owner sees it */
export interface AgentFeedbackItem {
  id: Id;
  rating: AgentFeedbackRating;
  reasons: AgentFeedbackReason[];
  comment: string;
  user: { id: Id; name: string };
  runId: Id | null;
  channelId: Id;
  messageId: Id;
  memoryId: Id | null;
  createdAt: IsoDate;
}

/** GET /api/agents/:agentId/feedback (owner and admins) */
export interface AgentFeedbackSummary {
  days: number;
  up: number;
  down: number;
  /** most frequent reasons of 👎 in the period */
  reasons: { reason: AgentFeedbackReason; count: number }[];
  recent: AgentFeedbackItem[];
}

/** lesson text written to the agent's memory from a 👎 (null = nothing to learn: no reason, no comment) */
export function lessonFromFeedback(input: { reasons: readonly AgentFeedbackReason[]; comment: string }): string | null {
  const reasons = [...new Set(input.reasons)].map((r) => AGENT_FEEDBACK_REASON_LESSONS[r]);
  const comment = input.comment.replace(/\s+/g, ' ').trim();
  if (!reasons.length && !comment) return null;
  const parts = ['Lesson from a reply rating'];
  if (reasons.length) parts.push(`: ${reasons.join('; ')}.`);
  else parts.push('.');
  if (comment) parts.push(` What to improve: ${comment}`);
  return parts.join('');
}

// ---- instruction proposals ------------------------------------------------------------------

export type AgentInstructionProposalStatus = 'pending' | 'accepted' | 'rejected' | 'superseded';

export interface AgentInstructionProposal {
  id: Id;
  orgId: Id;
  agentId: Id;
  agentName: string;
  runId: Id | null;
  proposedBy: { id: Id; name: string } | null;
  /** the instructions the agent saw when proposing */
  baseInstructions: string;
  proposedInstructions: string;
  /** the agent's current instructions (the diff is shown against these) */
  currentInstructions: string;
  rationale: string;
  status: AgentInstructionProposalStatus;
  decidedBy: { id: Id; name: string } | null;
  decidedAt: IsoDate | null;
  decisionNote: string;
  appliedInstructions: string | null;
  createdAt: IsoDate;
}

/** POST /api/agents/proposals/:id/decide */
export const decideInstructionProposalBodySchema = z.object({
  decision: z.enum(['accept', 'reject']),
  /** accept: the text to apply (edited proposal); default = the proposal as is */
  instructions: z.string().max(50_000).optional(),
  /** reject: why — stored as a lesson in the agent's memory */
  reason: z.string().trim().max(2000).optional(),
});
export type DecideInstructionProposalBody = z.input<typeof decideInstructionProposalBodySchema>;

export const MAX_PROPOSED_INSTRUCTIONS = 50_000;
