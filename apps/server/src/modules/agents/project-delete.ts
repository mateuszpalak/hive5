import type { Project } from '@hive/contracts';
import type { ModuleContext, Tx } from '../../sdk.ts';
import { conflict, sm } from '../../sdk.ts';
import { RUNNER_SERVER } from './types.ts';
import type { WorkspaceManager } from './workspace.ts';

/**
 * PLQ-631 (D89): the agents module's part of deleting an archived project.
 * - refused (409) while a run of the project is queued, running or blocked;
 * - the project's permission, stop, network and autonomy rules are deleted;
 * - runs, reviews and worktree cleanups stay without the project (usage and cost stay with the runs);
 * - after the commit: the project's checkouts under <HIVE_DATA_DIR>/workspaces and its base clones
 *   under <HIVE_DATA_DIR>/repos are removed. A `path` repository is never deleted (only pruned).
 */
export async function deleteProjectData(ctx: Pick<ModuleContext, 'identity'>, workspaces: WorkspaceManager, tx: Tx, project: Project): Promise<() => Promise<void>> {
  const [active] = await tx<{ id: string }[]>`
    SELECT id FROM agent_runs WHERE project_id = ${project.id} AND status IN ('queued', 'running', 'blocked') LIMIT 1`;
  if (active) throw conflict(sm('projectHasActiveRuns'));

  const dirs = await tx<{ dir: string }[]>`
    SELECT cwd AS dir FROM agent_runs WHERE project_id = ${project.id} AND runner = ${RUNNER_SERVER} AND cwd IS NOT NULL
    UNION SELECT workspace FROM agent_result_reviews WHERE project_id = ${project.id}
    UNION SELECT workspace FROM agent_worktree_cleanups WHERE project_id = ${project.id}`;
  const repos = await ctx.identity.listProjectRepos(project.id, tx);

  await tx`DELETE FROM agent_permission_rules WHERE project_id = ${project.id}`;
  await tx`DELETE FROM agent_stop_rules WHERE project_id = ${project.id}`;
  await tx`DELETE FROM agent_egress_projects WHERE project_id = ${project.id}`;
  await tx`DELETE FROM agent_autonomy_levels WHERE scope = 'project' AND scope_id = ${project.id}`;
  await tx`UPDATE agent_runs SET project_id = NULL, context = context - 'projectId' WHERE project_id = ${project.id}`;
  await tx`UPDATE agent_result_reviews SET project_id = NULL WHERE project_id = ${project.id}`;
  await tx`UPDATE agent_worktree_cleanups SET project_id = NULL WHERE project_id = ${project.id}`;

  return () =>
    workspaces.removeProjectFiles({
      projectId: project.id,
      repoIds: repos.map((r) => r.id),
      checkouts: dirs.map((d) => d.dir),
      pathRepos: [...repos.filter((r) => r.sourceKind === 'path').map((r) => r.source), ...(typeof project.settings?.['repoPath'] === 'string' ? [project.settings['repoPath']] : [])],
    });
}
