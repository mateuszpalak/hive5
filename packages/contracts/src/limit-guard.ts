import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { ProviderLimits } from './providers.ts';
import type { FlowBudgetStop } from './agent-decisions.ts';

export const LIMIT_PAUSE_PERCENT = 95;

export const BACKGROUND_RUN_MS = 60_000;

export interface LimitPauseWindow {
  id: string;
  label: string;
  usedPercent: number;
  resetsAt: IsoDate | null;
}

export function limitPauseWindow(limits: Pick<ProviderLimits, 'windows'> | null | undefined, threshold = LIMIT_PAUSE_PERCENT, now: Date = new Date()): LimitPauseWindow | null {
  let hit: LimitPauseWindow | null = null;
  for (const w of limits?.windows ?? []) {
    if (w.id !== 'five_hour' && w.id !== 'seven_day') continue;
    if (typeof w.usedPercent !== 'number' || w.usedPercent < threshold) continue;
    if (w.resetsAt && new Date(w.resetsAt).getTime() <= now.getTime()) continue;
    if (!hit || w.usedPercent > hit.usedPercent) hit = { id: w.id, label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt };
  }
  return hit;
}

export type LimitPauseReason = 'limit' | 'restart' | 'flow_budget';

export const RESTART_PAUSE_WINDOW: LimitPauseWindow = { id: 'restart', label: 'Restart', usedPercent: 0, resetsAt: null };

export type LimitPauseStatus = 'pending' | 'scheduled' | 'continued' | 'handed_off' | 'cancelled' | 'resumed';

export interface LimitPause {
  id: Id;
  reason: LimitPauseReason;
  flowBudget?: { flowId: Id; stop: FlowBudgetStop } | null;
  runId: Id;
  agentId: Id;
  agentName: string;
  orgId: Id;
  payerId: Id;
  payerName: string | null;
  actingUserId: Id;
  windowId: string;
  windowLabel: string;
  usedPercent: number;
  resetsAt: IsoDate | null;
  status: LimitPauseStatus;
  resumeAt: IsoDate | null;
  decidedBy: Id | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
  title: string;
  chat: { channelId: Id; threadId: Id | null; triggerMessageId: Id | null; conversationId: Id | null } | null;
}

export const LIMIT_PAUSE_ACTIONS = ['continue', 'after_reset', 'handed_off', 'cancel'] as const;
export type LimitPauseAction = (typeof LIMIT_PAUSE_ACTIONS)[number];

export const limitPauseDecisionSchema = z.object({
  action: z.enum(LIMIT_PAUSE_ACTIONS),
  handoffId: z.string().uuid().optional(),
});
export type LimitPauseDecision = z.input<typeof limitPauseDecisionSchema>;

export interface AgentChainLimits {
  maxRuns: number;
  maxFiveHourPercent: number;
}

export const DEFAULT_AGENT_CHAIN_LIMITS: AgentChainLimits = { maxRuns: 6, maxFiveHourPercent: 15 };

export const agentChainLimitsSchema = z.object({
  maxRuns: z.number().int().min(1).max(100),
  maxFiveHourPercent: z.number().int().min(1).max(100),
});

export interface AgentChainSettings {
  org: AgentChainLimits;
  orgIsDefault: boolean;
  channels: { channelId: Id; channelName: string; limits: AgentChainLimits }[];
}

export const agentChainSettingsBodySchema = z.object({
  org: agentChainLimitsSchema.optional(),
  channels: z
    .array(z.object({ channelId: z.string().uuid(), limits: agentChainLimitsSchema.nullable() }))
    .max(200)
    .optional(),
});
export type AgentChainSettingsBody = z.input<typeof agentChainSettingsBodySchema>;

export type ChainBrakeStatus = 'pending' | 'continued' | 'stopped';

export interface ChainStep {
  runId: Id;
  agentId: Id;
  agentName: string;
  calledBy: { kind: 'user' | 'agent'; id: Id; name: string };
  status: string;
  costUsd: number;
}

export interface ChainBrake {
  id: Id;
  orgId: Id;
  channelId: Id;
  channelName: string;
  chainId: Id;
  payerId: Id;
  payerName: string | null;
  status: ChainBrakeStatus;
  reason: 'runs' | 'percent';
  provider: string;
  runCount: number;
  allowedRuns: number;
  percentUsed: number | null;
  allowedPercent: number;
  payerFiveHourPercent: number | null;
  costUsd: number;
  steps: ChainStep[];
  triggerMessageId: Id;
  pendingAgentIds: Id[];
  pendingAgentNames: string[];
  grant: number;
  decidedBy: Id | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
}

export const chainBrakeDecisionSchema = z.object({ action: z.enum(['continue', 'stop']) });
export type ChainBrakeDecision = z.input<typeof chainBrakeDecisionSchema>;

export interface WindowTally {
  done: number;
  base: { usedPercent: number; resetsAt: string | null };
  last: { usedPercent: number; resetsAt: string | null };
}

export function tallyWindowShare(tally: WindowTally | null | undefined, now: { usedPercent: number; resetsAt: string | null }): WindowTally {
  const reading = { usedPercent: now.usedPercent, resetsAt: now.resetsAt };
  if (!tally) return { done: 0, base: reading, last: reading };
  const later = tally.last.resetsAt && now.resetsAt && new Date(now.resetsAt).getTime() > new Date(tally.last.resetsAt).getTime() + 60_000;
  const dropped = now.usedPercent < tally.last.usedPercent - 0.5;
  if (later || dropped) {
    const done = tally.done + Math.max(0, tally.last.usedPercent - tally.base.usedPercent);
    return { done, base: { usedPercent: 0, resetsAt: now.resetsAt }, last: reading };
  }
  return { done: tally.done, base: tally.base, last: reading };
}

export function tallyShare(tally: WindowTally): number {
  return Math.round((tally.done + Math.max(0, tally.last.usedPercent - tally.base.usedPercent)) * 10) / 10;
}

export function windowShareUsed(start: { usedPercent: number; resetsAt: string | null }, now: { usedPercent: number; resetsAt: string | null }): number {
  const reset = start.resetsAt && now.resetsAt && new Date(now.resetsAt).getTime() > new Date(start.resetsAt).getTime() + 60_000;
  const used = reset ? 100 - start.usedPercent + now.usedPercent : now.usedPercent - start.usedPercent;
  return Math.max(0, Math.round(used * 10) / 10);
}
