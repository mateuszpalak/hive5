import { isUuid, type Id, type ProjectTaskStagesResponse, type Task, type TaskProgressResponse } from '@hive/contracts';
import { z } from 'zod';
import { notFound, routeParams, sm } from '../../../sdk.ts';
import { projectTaskStages, taskProgress } from '../stages/load.ts';
import { uuid, type WorkflowRoutes } from './context.ts';

const agentRunsOfTask = z.array(z.object({ runId: z.string().refine(isUuid) })).catch([]);

function agentRunIds(task: Task): Id[] {
  return agentRunsOfTask.parse(task.context['agentRuns'] ?? []).map((r) => r.runId);
}

export function registerTaskStageRoutes(rt: WorkflowRoutes): void {
  const { ctx, mod, member } = rt;
  const { app, auth } = ctx;

  app.get('/projects/:projectId/task-stages', member, async (req): Promise<ProjectTaskStagesResponse> => {
    const org = auth.org(req);
    const { projectId } = routeParams(req, z.object({ projectId: uuid }));
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== org.id) throw notFound(sm('projectNotFound'));
    return { stages: await projectTaskStages(ctx, org.id, projectId) };
  });

  app.get('/tasks/:taskId/progress', member, async (req): Promise<TaskProgressResponse> => {
    const org = auth.org(req);
    const { taskId } = routeParams(req, z.object({ taskId: uuid }));
    const task = await ctx.services.optional('tasks')?.getTask(taskId);
    if (!task || task.orgId !== org.id) throw notFound(sm('taskNotFound'));
    return { progress: await taskProgress(ctx, mod.engine, { orgId: org.id, taskId, viewerId: auth.user(req).id, agentRunIds: agentRunIds(task) }) };
  });
}
