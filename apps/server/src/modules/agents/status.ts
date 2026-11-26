import type { AgentStatus, RunStatus } from '@hive/contracts';

/**
 * Agent status rules (herdr pattern):
 * - working: at least one run is executing
 * - blocked: a run waits for a human (approval) — "Czeka na Ciebie"
 * - done:    finished a turn the viewer has not seen yet
 * - idle:    nothing new
 *
 * The agents row stores the raw status and a `turn` counter (finished runs); each user's
 * `seen_turn` decides whether a stored `done` is shown as `done` or `idle` to them.
 */

export function viewerStatus(raw: AgentStatus, turn: number, seenTurn: number | null | undefined): AgentStatus {
  if (raw === 'working' || raw === 'blocked') return raw;
  if (raw === 'done' && turn > (seenTurn ?? 0)) return 'done';
  return 'idle';
}

/** Raw agent status from the statuses of its runs that are still active. */
export function aggregateStatus(activeRunStatuses: RunStatus[], finishedAny: boolean): AgentStatus {
  // waiting for a human decision or for the user's device to come online — both need the person
  if (activeRunStatuses.includes('blocked') || activeRunStatuses.includes('waiting_for_runner')) return 'blocked';
  if (activeRunStatuses.some((s) => s === 'running' || s === 'queued')) return 'working';
  return finishedAny ? 'done' : 'idle';
}

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ['succeeded', 'failed', 'cancelled'];

export function isTerminal(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}
