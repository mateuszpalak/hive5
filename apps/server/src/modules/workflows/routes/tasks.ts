import { z } from 'zod';
import { notFound, routeParams, sm, parseRequest } from '../../../sdk.ts';
import { uuid, type WorkflowRoutes } from './context.ts';

export function registerTaskRoutes(rt: WorkflowRoutes): void {
  const { ctx, member } = rt;
  const { app, auth } = ctx;

  app.get('/tasks', member, async (req) => {
    const org = auth.org(req);
    const q = parseRequest(z.object({ projectId: uuid }), req.query);
    const project = await ctx.identity.getProject(q.projectId);
    if (!project || project.orgId !== org.id) throw notFound(sm('projectNotFound'));
    const tasks = ctx.services.optional('tasks');
    if (!tasks) return { tasks: [], available: false };
    const list = await tasks.listTasks({ projectId: q.projectId, limit: 300 }).catch(() => []);
    return {
      tasks: list.slice(0, 300).map((t) => ({ id: t.id, number: t.number, title: t.title, status: t.status, priority: t.priority })),
      available: true,
    };
  });

  app.get('/tasks/:taskId', member, async (req) => {
    const org = auth.org(req);
    const { taskId } = routeParams(req, z.object({ taskId: uuid }));
    const task = await ctx.services
      .optional('tasks')
      ?.getTask(taskId)
      .catch(() => null);
    if (!task || task.orgId !== org.id) throw notFound(sm('taskNotFound'));
    return { task: { id: task.id, number: task.number, title: task.title, status: task.status, priority: task.priority, projectId: task.projectId, description: task.description } };
  });
}
