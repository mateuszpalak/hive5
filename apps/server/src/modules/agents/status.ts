import { ACTIVE_RUN_STATUSES, type AgentStatus, type RunStatus } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

export function viewerStatus(raw: AgentStatus, turn: number, seenTurn: number | null | undefined): AgentStatus {
  if (raw === 'working' || raw === 'blocked') return raw;
  if (raw === 'done' && turn > (seenTurn ?? 0)) return 'done';
  return 'idle';
}

export function aggregateStatus(activeRunStatuses: RunStatus[], finishedAny: boolean): AgentStatus {
  if (activeRunStatuses.includes('blocked') || activeRunStatuses.includes('waiting_for_runner')) return 'blocked';
  if (activeRunStatuses.some((s) => s === 'running' || s === 'queued')) return 'working';
  return finishedAny ? 'done' : 'idle';
}

export const DISPATCHED_RUN_STATUSES: readonly RunStatus[] = ACTIVE_RUN_STATUSES.filter((s) => s !== 'waiting_for_runner');

export function runStatusLiterals(db: Queryable, statuses: readonly RunStatus[]) {
  return db.unsafe(statuses.map((s) => `'${s}'`).join(', '));
}
