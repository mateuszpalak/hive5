import type { Queryable } from '../../sdk.ts';
import type { ReviewGit } from './review-git.ts';

export interface ParentSearch {
  id: string;
  workspace: string;
  branch: string | null;
  baseSha: string;
}

export async function trustedParent(db: Queryable, git: ReviewGit, row: ParentSearch, head: string, device: boolean, reviewedTree: string | null): Promise<string | null> {
  if (!reviewedTree) return null;
  const merged = await db<{ mergeSha: string }[]>`
    SELECT merge_sha FROM agent_result_reviews
    WHERE workspace = ${row.workspace} AND merge_branch = ${row.branch} AND status = 'merged' AND merge_sha IS NOT NULL AND id <> ${row.id}
    ORDER BY merged_at DESC LIMIT 1`;
  const candidates: string[] = [];
  if (device) {
    const [first] = await db<{ baseSha: string }[]>`
      SELECT base_sha FROM agent_result_reviews WHERE workspace = ${row.workspace} AND branch = ${row.branch} ORDER BY created_at ASC LIMIT 1`;
    candidates.push(...merged.map((m) => m.mergeSha), `${(first ?? row).baseSha}^`);
  } else {
    const [start] = await db<{ startCommit: string }[]>`SELECT start_commit FROM agent_workspace_starts WHERE workspace = ${row.workspace}`;
    candidates.push(...merged.map((m) => m.mergeSha), ...(start ? [start.startCommit] : []));
  }
  for (const candidate of candidates) {
    if ((await git.treeOf(row.workspace, candidate).catch(() => null)) !== reviewedTree) continue;
    if (!device && !(await git.isAncestor(row.workspace, candidate, head).catch(() => false))) continue;
    return candidate;
  }
  return null;
}
