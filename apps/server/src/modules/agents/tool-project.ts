import type { Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import * as repo from './repo.ts';

/**
 * PLQ-614 (PLQ-604 e2, D66): the project boundary of an agent's Hive5 tools. A run with a project
 * (`agent_runs.project_id`, PLQ-609) works only inside it: the task tools read and change only that
 * project's tasks, and `post_message` writes only in the run's own conversation, in channels of
 * that project and in channels without a project. A run without a project keeps the old behaviour.
 * Knowledge, memories and the code index stay org-wide (D66 f1) and are not limited here.
 */

/** the project a run works in, with its name for the tool errors */
export interface RunProjectRef {
  id: Id;
  name: string;
}

/**
 * The run's project read from its row (set when the run starts), resolved once per run and
 * cached. A project that is gone or in another org counts as no project.
 */
export function runProjectLoader(ctx: ModuleContext, runId: Id, orgId: Id): () => Promise<RunProjectRef | null> {
  let pending: Promise<RunProjectRef | null> | null = null;
  const load = async (): Promise<RunProjectRef | null> => {
    const run = await repo.getRun(ctx.db, runId);
    if (!run?.projectId) return null;
    const project = await ctx.identity.getProject(run.projectId).catch(() => null);
    // the row says the run has a project: if its name cannot be read, keep the boundary with the id
    if (!project) return { id: run.projectId, name: run.projectId };
    return project.orgId === orgId ? { id: project.id, name: project.name } : null;
  };
  return () => (pending ??= load());
}

/** The tool error when a task lies outside the run's project. */
export function taskOutsideProject(project: RunProjectRef): string {
  return `This run works in the project "${project.name}": it can read and change only tasks of that project. Ask a person to do this in the other project, or start a run there.`;
}

/** The tool error when `create_task` names another project. */
export function createOutsideProject(project: RunProjectRef): string {
  return `This run works in the project "${project.name}": it can create tasks only in that project. Leave out projectId, or ask a person to start a run in the other project.`;
}

/** The tool error when `post_message` names a channel of another project. */
export function channelOutsideProject(project: RunProjectRef): string {
  return `This run works in the project "${project.name}": it can write only in the conversation the request comes from, in channels of that project and in channels without a project.`;
}

/** May a project run write in a channel with this project? (null = a channel without a project) */
export function channelInProject(channelProjectId: Id | null | undefined, project: RunProjectRef): boolean {
  return !channelProjectId || channelProjectId === project.id;
}
