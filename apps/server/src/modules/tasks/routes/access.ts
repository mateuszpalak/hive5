import type { Actor, Id, Task } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { notFound, projectArchived, sm } from '../../../sdk.ts';
import type { LinearBridge } from '../linear-bridge.ts';
import type { TasksServiceImpl } from '../service.ts';

type Req = Parameters<ModuleContext['auth']['user']>[0];

export type TaskRoutes = ReturnType<typeof taskRoutes>;

export function taskRoutes(ctx: ModuleContext, service: TasksServiceImpl, linear: LinearBridge) {
  const { auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };

  const userActor = (req: Req): Actor => ({ kind: 'user', id: auth.user(req).id });

  async function taskFor(req: Req, taskId: Id): Promise<Task> {
    const task = await service.getTask(taskId);
    if (!task) throw notFound(sm('taskNotFound'));
    await auth.assertOrgRole(auth.user(req).id, task.orgId);
    return task;
  }

  async function writableTaskFor(req: Req, taskId: Id): Promise<Task> {
    const task = await taskFor(req, taskId);
    if ((await ctx.identity.getProject(task.projectId))?.archivedAt) throw projectArchived();
    return task;
  }

  async function projectFor(req: Req, projectId: Id) {
    const project = await ctx.identity.getProject(projectId);
    if (!project) throw notFound(sm('projectNotFound'));
    await auth.assertOrgRole(auth.user(req).id, project.orgId);
    return project;
  }

  async function boardFor(projectId: Id, boardId: Id) {
    const board = await service.getBoard(boardId);
    if (!board || board.projectId !== projectId) throw notFound(sm('boardNotFound'));
    return board;
  }

  return { ctx, app: ctx.app, auth, service, linear, member, admin, userActor, taskFor, writableTaskFor, projectFor, boardFor };
}
