import { z } from 'zod';
import type { Id, IsoDate, UserSettings } from './domain.ts';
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
  /**
   * PLQ-617 (D67 c1): until when the same session stays for its payer ("same session (until
   * 18:40)"); null when the run has no resume window (an older device, a server run) or it ended.
   */
  windowEndsAt: IsoDate | null;
  /** PLQ-617 (D67 b1): the run was started with "Wait for me" and its window is still open */
  waiting: boolean;
  /** PLQ-617: the caller may "End" the window now (the payer, while it is open) */
  canEnd: boolean;
}

/** PLQ-617: `POST /api/agents/runs/:id/release` ("End") */
export interface ReleaseRunResponse {
  runId: Id;
  /** the device got `run.release` now; false when it is offline (the window then ends by itself there) */
  deviceNotified: boolean;
}

/** PLQ-617: the link fragment of the "waiting for you" notice (the Notice Island shows it, D67 e1) */
export const RUN_WAITING_HASH = '#waiting';

/** PLQ-617 (D67 b1 c1): how long a run's session and folder stay for "Add an instruction". */
export type ResumeWindow = '1h' | '24h' | '7d';
export const RESUME_WINDOWS = ['1h', '24h', '7d'] as const satisfies readonly ResumeWindow[];
export const RESUME_WINDOW_MS: Readonly<Record<ResumeWindow, number>> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000 };
export const DEFAULT_RESUME_WINDOW: ResumeWindow = '24h';
export type RunEndMode = 'end' | 'wait';

/** The person's run-end settings with defaults: ends by itself, a 24 h window (D67 b1 c1). */
export function runEndOf(settings: Pick<UserSettings, 'runEnd'> | null | undefined): { mode: RunEndMode; window: ResumeWindow } {
  const v = settings?.runEnd;
  const window = v?.window && (RESUME_WINDOWS as readonly string[]).includes(v.window) ? v.window : DEFAULT_RESUME_WINDOW;
  return { mode: v?.mode === 'wait' ? 'wait' : 'end', window };
}

/**
 * When a run's resume window ends: `finishedAt + windowMs`, unless it was released ("End", or a
 * same-session continuation took the session over). Null: no window, not finished, or released.
 */
export function resumeWindowEndsAt(run: { finishedAt: IsoDate | null; windowMs: number | null; releasedAt: IsoDate | null }): Date | null {
  if (!run.finishedAt || !run.windowMs || run.releasedAt) return null;
  const end = new Date(new Date(run.finishedAt).getTime() + run.windowMs);
  return Number.isNaN(end.getTime()) ? null : end;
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
