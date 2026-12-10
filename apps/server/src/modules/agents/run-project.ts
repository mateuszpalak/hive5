import type { AgentRunContext, Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { isUuid } from './repo-routing.ts';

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
      .optional('agentTasks')
      ?.getTask(context.taskId)
      .catch(() => null);
    const fromTask = task && task.orgId === orgId ? await inOrg(task.projectId) : null;
    if (fromTask) return fromTask;
  }
  if (isUuid(context.workflowRunId)) {
    const wfRun = await ctx.services
      .optional('agentWorkflows')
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
