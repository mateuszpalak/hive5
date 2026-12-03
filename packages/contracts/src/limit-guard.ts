import { z } from 'zod';
import type { Id, IsoDate, ProviderLimits } from './domain.ts';
import type { FlowBudgetStop } from './agent-decisions.ts';

/**
 * Two brakes that protect the payer's Claude limit (PLQ-414 "the caller pays").
 *
 * F7: **pause at 95 % of the limit.** While a run works, the payer's 5-hour and weekly windows are
 * watched (limits pushed by the run, the stored snapshot). When one reaches `LIMIT_PAUSE_PERCENT`,
 * the run stops at the next step boundary (after a tool result or a finished turn), keeps its
 * provider session and waits in `blocked` for the person: continue now (spend the rest), hand the
 * work off ("Hand off…"), resume automatically when the window resets, or cancel.
 *
 * F12: **autonomy brake for agent ↔ agent chains.** Agents that call each other in a conversation
 * without a human message in between may do at most `maxRuns` runs, or use `maxFiveHourPercent`
 * of the payer's 5-hour window of the provider that runs the turn (Claude or Codex, PLQ-440),
 * before the chain waits for a person ("Continue (+N)" / "Stop the chain"). Only runs paid by the
 * same payer in the same chain count. Defaults per org (Settings → Agents, admins) with
 * per-channel overrides.
 */

export const LIMIT_PAUSE_PERCENT = 95;

/**
 * Work longer than this "works in the background": it keeps running on the server / device when the person
 * closes the app, and they are notified when it ends (also for chat replies).
 */
export const BACKGROUND_RUN_MS = 60_000;

export interface LimitPauseWindow {
  id: string;
  label: string;
  usedPercent: number;
  resetsAt: IsoDate | null;
}

/**
 * The 5-hour / weekly window at or above `threshold` % (whose reset is still ahead), the fuller one
 * first. Null when every window is below it or unknown.
 */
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

/** `flow_budget` (PLQ-561 PR 7, D57): the run's decide-and-report flow reached its budget */
export type LimitPauseReason = 'limit' | 'restart' | 'flow_budget';

/** the placeholder window of a `restart` pause */
export const RESTART_PAUSE_WINDOW: LimitPauseWindow = { id: 'restart', label: 'Restart', usedPercent: 0, resetsAt: null };

export type LimitPauseStatus = 'pending' | 'scheduled' | 'continued' | 'handed_off' | 'cancelled' | 'resumed';

/** A run paused at 95 % of its payer's limit: the card in the conversation / on the dashboard. */
export interface LimitPause {
  id: Id;
  /**
   * PLQ-436: `limit` = stopped at 95 % of the payer's window; `restart` = a server / Hive5 Core
   * restart interrupted the run ("Interrupted by a restart"); it waits for "Continue" instead of
   * resuming by itself (the window fields are then `restart` / 0 and mean nothing).
   * PLQ-561 PR 7: `flow_budget` = the decide-and-report flow reached its budget (`flowBudget`); the
   * payer or an admin decides "Continue (+N)" (`continue`) or "End" (`cancel`).
   */
  reason: LimitPauseReason;
  /** `flow_budget` pauses: the flow and why it stopped (absent on other pauses) */
  flowBudget?: { flowId: Id; stop: FlowBudgetStop } | null;
  runId: Id;
  agentId: Id;
  agentName: string;
  orgId: Id;
  /** whose limit (PLQ-414 payer) */
  payerId: Id;
  payerName: string | null;
  /** the person behind the run (acting user) */
  actingUserId: Id;
  windowId: string;
  windowLabel: string;
  usedPercent: number;
  resetsAt: IsoDate | null;
  status: LimitPauseStatus;
  /** "Resume after the reset": when the run continues by itself */
  resumeAt: IsoDate | null;
  decidedBy: Id | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
  /** title of the run (chat: the person's message) */
  title: string;
  /** set when the run belongs to a chat conversation */
  chat: { channelId: Id; threadId: Id | null; triggerMessageId: Id | null; conversationId: Id | null } | null;
}

export const LIMIT_PAUSE_ACTIONS = ['continue', 'after_reset', 'handed_off', 'cancel'] as const;
export type LimitPauseAction = (typeof LIMIT_PAUSE_ACTIONS)[number];

export const limitPauseDecisionSchema = z.object({
  action: z.enum(LIMIT_PAUSE_ACTIONS),
  /** handed_off: the "Hand off…" request that took the work over */
  handoffId: z.string().uuid().optional(),
});
export type LimitPauseDecision = z.input<typeof limitPauseDecisionSchema>;

// ---- F12: chain brake ---------------------------------------------------------------------------

export interface AgentChainLimits {
  /** agent-triggered runs allowed before the chain asks a person */
  maxRuns: number;
  /** share of the payer's 5-hour window the chain may use before it asks */
  maxFiveHourPercent: number;
}

export const DEFAULT_AGENT_CHAIN_LIMITS: AgentChainLimits = { maxRuns: 6, maxFiveHourPercent: 15 };

export const agentChainLimitsSchema = z.object({
  maxRuns: z.number().int().min(1).max(100),
  maxFiveHourPercent: z.number().int().min(1).max(100),
});

/** Settings → Agents: the org default and per-channel overrides */
export interface AgentChainSettings {
  org: AgentChainLimits;
  /** true when the org never saved its own values (the defaults apply) */
  orgIsDefault: boolean;
  channels: { channelId: Id; channelName: string; limits: AgentChainLimits }[];
}

export const agentChainSettingsBodySchema = z.object({
  org: agentChainLimitsSchema.optional(),
  /** null limits = remove the channel's override */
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
  /** who triggered this run: the person (first step) or the agent that mentioned it */
  calledBy: { kind: 'user' | 'agent'; id: Id; name: string };
  status: string;
  costUsd: number;
}

/** An agent ↔ agent chain that waits for a person: the card in the conversation / on the dashboard. */
export interface ChainBrake {
  id: Id;
  orgId: Id;
  channelId: Id;
  channelName: string;
  /** root human message of the chain */
  chainId: Id;
  payerId: Id;
  payerName: string | null;
  status: ChainBrakeStatus;
  /** what stopped the chain */
  reason: 'runs' | 'percent';
  /**
   * PLQ-440: whose 5-hour window `percentUsed` / `payerFiveHourPercent` are (`claude`, `codex`):
   * the provider that braked, or the provider of the first waiting agent when the run count did
   */
  provider: string;
  /** agent-triggered runs so far / allowed (before the decision) */
  runCount: number;
  allowedRuns: number;
  /** share of the provider's 5-hour window the chain used (null: unknown) / allowed */
  percentUsed: number | null;
  allowedPercent: number;
  /** the payer's 5-hour window used now (null: no reading); shown when the chain's share is unknown */
  payerFiveHourPercent: number | null;
  costUsd: number;
  steps: ChainStep[];
  /** the agent reply that would trigger the next runs, and the agents it called */
  triggerMessageId: Id;
  pendingAgentIds: Id[];
  pendingAgentNames: string[];
  /** "Continue (+N)" adds this many runs (the configured maxRuns) */
  grant: number;
  decidedBy: Id | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
}

export const chainBrakeDecisionSchema = z.object({ action: z.enum(['continue', 'stop']) });
export type ChainBrakeDecision = z.input<typeof chainBrakeDecisionSchema>;

/**
 * PLQ-561 PR 7: the share of a provider's 5-hour window a long flow used, summed over every window
 * it spans (D57: "counted from the flow's start across windows"). `base` is the reading the current
 * window is counted from (the flow's first reading, then 0 after each reset), `last` the latest
 * reading and `done` what earlier windows added up to (each one counted up to its last reading, so
 * usage between the last reading and the reset is not counted; readings come at every step).
 */
export interface WindowTally {
  done: number;
  base: { usedPercent: number; resetsAt: string | null };
  last: { usedPercent: number; resetsAt: string | null };
}

/** Add one reading to a tally (a later reset time, or a drop in use, means the window reset). */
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

/** The share a tally adds up to (percentage points of a 5-hour window; may exceed 100). */
export function tallyShare(tally: WindowTally): number {
  return Math.round((tally.done + Math.max(0, tally.last.usedPercent - tally.base.usedPercent)) * 10) / 10;
}

/** Used share of a window between two readings (a reset in between counts what was left before it). */
export function windowShareUsed(start: { usedPercent: number; resetsAt: string | null }, now: { usedPercent: number; resetsAt: string | null }): number {
  const reset = start.resetsAt && now.resetsAt && new Date(now.resetsAt).getTime() > new Date(start.resetsAt).getTime() + 60_000;
  const used = reset ? 100 - start.usedPercent + now.usedPercent : now.usedPercent - start.usedPercent;
  return Math.max(0, Math.round(used * 10) / 10);
}
