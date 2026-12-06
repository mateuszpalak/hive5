import type { Id } from './domain.ts';

// ---- one small, tool-less model call (implemented by the agents module) --------------------------

export interface QuickJudgeInput {
  orgId: Id;
  /** whose provider account pays */
  payerUserId: Id;
  provider?: string;
  system: string;
  prompt: string;
  signal?: AbortSignal;
  /**
   * PLQ-528: `cheapest` (default, short scoring answers) or `default`, the provider's default model
   * for a larger structured answer (a workflow draft)
   */
  model?: 'cheapest' | 'default';
  /** abandon the call after this many ms (default 45 s, capped at 5 min) */
  timeoutMs?: number;
}

/**
 * PLQ-571 (D60 f2): the call runs on an online device the payer owns. `no_device`: they have none
 * online; `device_outdated`: their online devices run a Hive5 app without judge jobs.
 */
export type QuickJudgeResult =
  { ok: true; text: string; model: string | null } | { ok: false; reason: 'no_account' | 'limit' | 'unavailable' | 'error' | 'no_device' | 'device_outdated'; error?: string };
