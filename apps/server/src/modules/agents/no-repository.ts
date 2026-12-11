import type { AgentRunDetails } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

type RunShape = Pick<AgentRunDetails, 'id' | 'context' | 'branch' | 'cwd' | 'runtime'>;

export function noRepositoryFrom(run: RunShape, stored: { repoId: string | null; jobWorkspace: string | null }): boolean {
  const { context } = run;
  if (run.branch || stored.repoId || context.taskId || context.repoId || context.workspace === 'none' || context['claudeImport']) return false;
  return run.runtime === 'device' ? stored.jobWorkspace === 'none' : run.cwd !== null;
}

export async function runHasNoRepository(db: Queryable, run: RunShape): Promise<boolean> {
  const [row] = await db<{ repoId: string | null; jobWorkspace: string | null }[]>`
    SELECT repo_id, runner_job->>'workspace' AS job_workspace FROM agent_runs WHERE id = ${run.id}`;
  return row ? noRepositoryFrom(run, row) : false;
}
