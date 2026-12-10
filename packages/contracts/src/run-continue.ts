import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { UserSettings } from './user-settings.ts';
import type { AgentRunDetails } from './modules.ts';

export type ContinueRunMode = 'revise' | 'same_session' | 'new_session';
export const CONTINUE_RUN_MODES = ['revise', 'same_session', 'new_session'] as const satisfies readonly ContinueRunMode[];

export const CONTINUABLE_RUN_STATUSES = ['succeeded', 'failed', 'cancelled'] as const;

export const MAX_CONTINUE_TEXT = 20_000;

export const continueRunBodySchema = z.object({
  text: z.string().trim().min(1).max(MAX_CONTINUE_TEXT),
  requestId: z.string().trim().min(1).max(200).optional(),
  fresh: z.boolean().optional(),
});
export type ContinueRunRequest = z.infer<typeof continueRunBodySchema>;

export interface RunContinuation {
  runId: Id;
  session: 'same' | 'new';
}

export interface ContinueRunResponse {
  run: AgentRunDetails;
  mode: ContinueRunMode;
  continuesRunId: Id;
}

export interface ContinueRunPreview {
  runId: Id;
  mode: ContinueRunMode | null;
  payer: boolean;
  outsideWorkflow: boolean;
  direct: boolean;
  windowEndsAt: IsoDate | null;
  waiting: boolean;
  canEnd: boolean;
}

export interface ReleaseRunResponse {
  runId: Id;
  deviceNotified: boolean;
}

export const RUN_WAITING_HASH = '#waiting';

export type ResumeWindow = '1h' | '24h' | '7d';
export const RESUME_WINDOWS = ['1h', '24h', '7d'] as const satisfies readonly ResumeWindow[];
export const RESUME_WINDOW_MS: Readonly<Record<ResumeWindow, number>> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000 };
export const DEFAULT_RESUME_WINDOW: ResumeWindow = '24h';
export type RunEndMode = 'end' | 'wait';

export function runEndOf(settings: Pick<UserSettings, 'runEnd'> | null | undefined): { mode: RunEndMode; window: ResumeWindow } {
  const v = settings?.runEnd;
  const window = v?.window && (RESUME_WINDOWS as readonly string[]).includes(v.window) ? v.window : DEFAULT_RESUME_WINDOW;
  return { mode: v?.mode === 'wait' ? 'wait' : 'end', window };
}

export function resumeWindowEndsAt(run: { finishedAt: IsoDate | null; windowMs: number | null; releasedAt: IsoDate | null }): Date | null {
  if (!run.finishedAt || !run.windowMs || run.releasedAt) return null;
  const end = new Date(new Date(run.finishedAt).getTime() + run.windowMs);
  return Number.isNaN(end.getTime()) ? null : end;
}

export function continueRunMode(input: { callerId: Id; payerId: Id; openReview: boolean; fresh: boolean; sessionExists: boolean }): ContinueRunMode {
  if (input.openReview) return 'revise';
  if (input.callerId !== input.payerId || input.fresh) return 'new_session';
  return input.sessionExists ? 'same_session' : 'new_session';
}
