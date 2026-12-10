import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';

export const WORKTREE_MERGE_CLEANUP_MODES = ['auto', 'ask', 'never'] as const;
export const worktreeMergeCleanupSchema = z.enum(WORKTREE_MERGE_CLEANUP_MODES);
export type WorktreeMergeCleanup = z.infer<typeof worktreeMergeCleanupSchema>;
export const DEFAULT_WORKTREE_MERGE_CLEANUP: WorktreeMergeCleanup = 'ask';

export const worktreeCleanupSettingsBodySchema = z.object({ onMerge: worktreeMergeCleanupSchema });
export type WorktreeCleanupSettingsBody = z.infer<typeof worktreeCleanupSettingsBodySchema>;

export type WorktreeCleanupBlocker = 'dirty' | 'unmerged_commits' | 'active_run';

export type WorktreeCleanupStatus = 'pending' | 'removed' | 'kept' | 'failed';

export interface WorktreeCleanup {
  id: Id;
  orgId: Id;
  taskId: Id | null;
  taskTitle: string | null;
  projectId: Id | null;
  projectName: string | null;
  repoId?: Id | null;
  branch: string;
  repo: string;
  pullNumber: number;
  pullUrl: string | null;
  status: WorktreeCleanupStatus;
  blockers: WorktreeCleanupBlocker[];
  automatic: boolean;
  error: string | null;
  decidedBy: Id | null;
  decidedByName: string | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
  canDecide: boolean;
}

export interface WorktreeCleanupListing {
  onMerge: WorktreeMergeCleanup;
  canManage: boolean;
  cleanups: WorktreeCleanup[];
}
