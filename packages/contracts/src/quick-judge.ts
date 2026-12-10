import type { Id } from './primitives.ts';

export interface QuickJudgeInput {
  orgId: Id;
  payerUserId: Id;
  provider?: string;
  system: string;
  prompt: string;
  signal?: AbortSignal;
  model?: 'cheapest' | 'default';
  timeoutMs?: number;
}

export type QuickJudgeResult =
  { ok: true; text: string; model: string | null } | { ok: false; reason: 'no_account' | 'limit' | 'unavailable' | 'error' | 'no_device' | 'device_outdated'; error?: string };
