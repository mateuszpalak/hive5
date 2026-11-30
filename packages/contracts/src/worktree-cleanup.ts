import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';

/**
 * PLQ-437: cleaning up an agent's server worktree (`hive/task-<n>`, `hive/run-<id>`) after its
 * pull request was merged on GitHub. The organisation chooses what happens ("remove worktree
 * after merge"):
 *
 * - `auto` : remove the worktree right away when nothing would be lost (clean files, the
 *   worktree's commit is in the merged PR, no agent working there); otherwise ask
 * - `ask`  : a person decides ("Remove worktree" / "Keep"); the default
 * - `never`: leave the worktree on disk
 *
 * The branch always stays. Only server worktrees are tracked: device runs work in the person's
 * own checkout, and the parallel-run worktrees a device creates are removed when the run ends.
 */
export const WORKTREE_MERGE_CLEANUP_MODES = ['auto', 'ask', 'never'] as const;
export const worktreeMergeCleanupSchema = z.enum(WORKTREE_MERGE_CLEANUP_MODES);
export type WorktreeMergeCleanup = z.infer<typeof worktreeMergeCleanupSchema>;
export const DEFAULT_WORKTREE_MERGE_CLEANUP: WorktreeMergeCleanup = 'ask';

export const worktreeCleanupSettingsBodySchema = z.object({ onMerge: worktreeMergeCleanupSchema });
export type WorktreeCleanupSettingsBody = z.infer<typeof worktreeCleanupSettingsBodySchema>;

/** why a merged PR's worktree was not removed automatically */
export type WorktreeCleanupBlocker =
  /** uncommitted or untracked files in the worktree */
  | 'dirty'
  /** the worktree's HEAD is not part of the merged pull request */
  | 'unmerged_commits'
  /** an agent run is queued or working in the worktree */
  | 'active_run';

export type WorktreeCleanupStatus = 'pending' | 'removed' | 'kept' | 'failed';

export interface WorktreeCleanup {
  id: Id;
  orgId: Id;
  taskId: Id | null;
  taskTitle: string | null;
  projectId: Id | null;
  projectName: string | null;
  /** D36: the project repository of the worktree; null on servers or worktrees from before D36 */
  repoId?: Id | null;
  branch: string;
  /** GitHub `owner/name` */
  repo: string;
  pullNumber: number;
  pullUrl: string | null;
  status: WorktreeCleanupStatus;
  blockers: WorktreeCleanupBlocker[];
  /** removed by the `auto` setting, not by a person */
  automatic: boolean;
  error: string | null;
  decidedBy: Id | null;
  decidedByName: string | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
  /** the viewer may remove or keep it (people who ran agents there, admins) */
  canDecide: boolean;
}

export interface WorktreeCleanupListing {
  onMerge: WorktreeMergeCleanup;
  /** the viewer may change `onMerge` (admins) */
  canManage: boolean;
  cleanups: WorktreeCleanup[];
}
