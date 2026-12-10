import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { UserSettings } from './user-settings.ts';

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

export const AGENT_REPLY_STYLE_PROMPT: Record<AgentReplyStyle, string> = {
  simple: 'Reply simply, without jargon: in plain language, briefly, with the conclusion first. Do not mention tool names, file paths or commands unless this person asks for them.',
  technical: 'Reply technically, with details: give file names, commands, code snippets, the tools used and the reasons for decisions.',
};

export function agentReplyStyleOf(settings: Pick<UserSettings, 'agentReplyStyle'> | null | undefined): AgentReplyStyle | null {
  const v = settings?.agentReplyStyle;
  return v === 'simple' || v === 'technical' ? v : null;
}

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

export const AGENT_FEEDBACK_REASON_LESSONS: Record<AgentFeedbackReason, string> = {
  too_long: 'the reply was too long: write shorter',
  wrong: 'the reply contained something untrue: check the facts before you reply',
  off_topic: 'the reply did not stick to the question',
  tone: 'the tone of the reply did not fit',
  too_shallow: 'the reply lacked specifics',
};

export const LESSON_TAG = 'lekcja';
export const LESSON_SUGGESTION_TAG = 'sugestia';

export const agentFeedbackBodySchema = z.object({
  messageId: z.string().uuid(),
  rating: z.enum(['up', 'down']),
  reasons: z.array(z.enum(AGENT_FEEDBACK_REASONS)).max(AGENT_FEEDBACK_REASONS.length).default([]),
  comment: z.string().trim().max(2000).default(''),
});
export type AgentFeedbackBody = z.input<typeof agentFeedbackBodySchema>;

export type AgentLessonState = 'shared' | 'suggested' | null;

export interface AgentFeedbackResult {
  rating: AgentFeedbackRating;
  lesson: AgentLessonState;
  memoryId: Id | null;
}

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

export interface AgentFeedbackSummary {
  days: number;
  up: number;
  down: number;
  reasons: { reason: AgentFeedbackReason; count: number }[];
  recent: AgentFeedbackItem[];
}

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

export type AgentInstructionProposalStatus = 'pending' | 'accepted' | 'rejected' | 'superseded';

export interface AgentInstructionProposal {
  id: Id;
  orgId: Id;
  agentId: Id;
  agentName: string;
  runId: Id | null;
  proposedBy: { id: Id; name: string } | null;
  baseInstructions: string;
  proposedInstructions: string;
  currentInstructions: string;
  rationale: string;
  status: AgentInstructionProposalStatus;
  decidedBy: { id: Id; name: string } | null;
  decidedAt: IsoDate | null;
  decisionNote: string;
  appliedInstructions: string | null;
  createdAt: IsoDate;
}

export const decideInstructionProposalBodySchema = z.object({
  decision: z.enum(['accept', 'reject']),
  instructions: z.string().max(50_000).optional(),
  reason: z.string().trim().max(2000).optional(),
});
export type DecideInstructionProposalBody = z.input<typeof decideInstructionProposalBodySchema>;

export const MAX_PROPOSED_INSTRUCTIONS = 50_000;
