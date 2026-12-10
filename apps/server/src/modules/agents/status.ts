import type { AgentStatus, RunStatus } from '@hive/contracts';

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

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ['succeeded', 'failed', 'cancelled'];

export function isTerminal(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}
