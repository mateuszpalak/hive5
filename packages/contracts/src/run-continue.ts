import { z } from 'zod';
import type { Id } from './domain.ts';
import type { AgentRunDetails } from './modules.ts';

/**
 * PLQ-612 (D67): continue a finished agent run (`POST /api/agents/runs/:id/continue {text}`).
 *
 * A continuation is a **new run** linked to its source (`context.continuation`), never more turns
 * of the same run. How it runs:
 *
 * - `revise`:      the source's worktree has an open result review with a version: the text is
 *                  "Revise" feedback (D28), so the next version needs a new acceptance;
 * - `same_session`: the caller is the source run's payer and the provider session still exists:
 *                  the same device, folder and session (D9, D60 c1);
 * - `new_session`: anyone else who may read the run, the payer whose session is gone, or the payer
 *                  who asked for `fresh`: a new session with the context (instruction, result,
 *                  changed files) on the caller's own device and limit. The source's device is
 *                  never carried over to another person.
 *
 * Only people in the Hive5 app continue a run: personal API tokens (scripts, MCP, agents) cannot.
 */
export type ContinueRunMode = 'revise' | 'same_session' | 'new_session';
export const CONTINUE_RUN_MODES = ['revise', 'same_session', 'new_session'] as const satisfies readonly ContinueRunMode[];

/** Statuses a run can be continued from: it has ended. A working run takes a steer instead. */
export const CONTINUABLE_RUN_STATUSES = ['succeeded', 'failed', 'cancelled'] as const;

export const MAX_CONTINUE_TEXT = 20_000;

export const continueRunBodySchema = z.object({
  text: z.string().trim().min(1).max(MAX_CONTINUE_TEXT),
  /** the same id returns the same continuation (a retried click) */
  requestId: z.string().trim().min(1).max(200).optional(),
  /**
   * g1: start in a new session on one of the caller's own devices instead of the source's device
   * (e.g. that device stays offline). Ignored while the run has an open review (`revise`).
   */
  fresh: z.boolean().optional(),
});
export type ContinueRunRequest = z.infer<typeof continueRunBodySchema>;

/** `context.continuation` of a continuation run: what it continues and how (set by the server only). */
export interface RunContinuation {
  runId: Id;
  session: 'same' | 'new';
}

export interface ContinueRunResponse {
  /** the new run (for `revise`: the revision run of the review) */
  run: AgentRunDetails;
  mode: ContinueRunMode;
  continuesRunId: Id;
}

/**
 * PLQ-613: `GET /api/agents/runs/:id/continue`: how "Add an instruction" would go for the caller
 * right now, so the run page can say "same session" or "new session with context" before sending.
 * Same rules as the `POST` (app sessions only; whoever may read the run).
 */
export interface ContinueRunPreview {
  runId: Id;
  /** `null` while the run still works (it takes a correction instead) */
  mode: ContinueRunMode | null;
  /** the caller is the run's payer: only they may ask for `fresh` (the same session otherwise stays theirs) */
  payer: boolean;
  /** the run was a workflow step: a continuation runs outside the workflow (the flow has moved on) */
  outsideWorkflow: boolean;
  /** the run started in a DM / group DM: the conversation goes on there (people write on) */
  direct: boolean;
}

/**
 * Which way a continuation goes (pure). `sessionExists` is asked only for the payer: another
 * person never resumes the payer's session.
 */
export function continueRunMode(input: { callerId: Id; payerId: Id; openReview: boolean; fresh: boolean; sessionExists: boolean }): ContinueRunMode {
  if (input.openReview) return 'revise';
  if (input.callerId !== input.payerId || input.fresh) return 'new_session';
  return input.sessionExists ? 'same_session' : 'new_session';
}
