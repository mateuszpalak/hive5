import type { AgentRunContext, Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { isUuid } from './repo-routing.ts';

/**
 * PLQ-609 (PLQ-604 e2): the project an agent run works for, stored on `agent_runs.project_id`
 * so run lists can follow the current project. The order is the run's own `projectId`, then the
 * task's project, the workflow run's project and the chat channel's project; the first one that
 * belongs to the run's organization wins. null = the run has no project (a DM, an agent page
 * start without a project).
 *
 * It does not change the run's context or who may read it (migration 284 backfills existing runs
 * in the same order); the Hive5 task and chat tools stay inside it (`tool-project.ts`, PLQ-614).
 */
export async function resolveRunProject(ctx: ModuleContext, orgId: Id, context: AgentRunContext): Promise<Id | null> {
  const inOrg = async (projectId: Id | null | undefined): Promise<Id | null> => {
    if (!isUuid(projectId)) return null;
    const project = await ctx.identity.getProject(projectId).catch(() => null);
    return project && project.orgId === orgId ? project.id : null;
  };
  const own = await inOrg(context.projectId);
  if (own) return own;
  if (isUuid(context.taskId)) {
    const task = await ctx.services
      .optional('tasks')
      ?.getTask(context.taskId)
      .catch(() => null);
    const fromTask = task && task.orgId === orgId ? await inOrg(task.projectId) : null;
    if (fromTask) return fromTask;
  }
  if (isUuid(context.workflowRunId)) {
    const wfRun = await ctx.services
      .optional('workflows')
      ?.getRun(context.workflowRunId)
      .catch(() => null);
    const fromWorkflow = wfRun && wfRun.orgId === orgId ? await inOrg(wfRun.projectId) : null;
    if (fromWorkflow) return fromWorkflow;
  }
  if (isUuid(context.channelId)) {
    const channel = await ctx.services
      .optional('chat')
      ?.getChannel(context.channelId)
      .catch(() => null);
    const fromChannel = channel && channel.orgId === orgId ? await inOrg(channel.projectId) : null;
    if (fromChannel) return fromChannel;
  }
  return null;
}
