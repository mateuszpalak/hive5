import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isRunActive, type Id, type ResultReview, type RunStatus } from '@hive/contracts';
import { commentKeys, useRunWorktree } from '../review/comments-api';

export interface RunChanges {
  exist: boolean;
  source: 'worktree' | 'review';
  count: number | null;
}

export function useRunChanges(runId: Id, status: RunStatus, review: ResultReview | null, worktree: boolean): RunChanges {
  const qc = useQueryClient();
  const active = isRunActive(status);
  const source = review !== null && (!active || !worktree) ? 'review' : 'worktree';
  const exist = review !== null || worktree;
  const live = useRunWorktree(runId, { live: active, enabled: worktree && source === 'worktree' }).data;
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active) {
      void qc.invalidateQueries({ queryKey: commentKeys.worktree(runId) });
      void qc.invalidateQueries({ queryKey: commentKeys.ofRun(runId) });
    }
    wasActive.current = active;
  }, [active, qc, runId]);
  const files = source === 'review' ? review?.versions.at(-1)?.files : live?.available ? live.files : undefined;
  return { exist, source, count: files?.length ?? null };
}
