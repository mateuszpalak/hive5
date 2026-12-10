import type { Id } from '@hive/contracts';
import type { ChatMessage } from '../../types';

export interface MessageFlags {
  streaming: boolean;
  limitPaused: boolean;
  restartPaused: boolean;
  planWaiting: boolean;
  runId: Id | null;
}

export function messageFlags(m: ChatMessage): MessageFlags {
  const streaming = m.metadata?.['streaming'] === true;
  const limitPaused = streaming && m.metadata?.['limitPaused'] === true;
  const restartPaused = limitPaused && m.metadata?.['pauseReason'] === 'restart';
  const planWaiting = streaming && !limitPaused && m.metadata?.['planWaiting'] === true;
  const runId = typeof m.metadata?.['runId'] === 'string' ? (m.metadata['runId'] as Id) : null;
  return { streaming, limitPaused, restartPaused, planWaiting, runId };
}
