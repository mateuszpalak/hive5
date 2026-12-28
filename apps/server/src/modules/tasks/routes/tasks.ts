import { z } from 'zod';
import { projectArchived, routeParams, parseRequest } from '../../../sdk.ts';
import { taskLinkInfo } from '../link-info.ts';
import type { TaskRoutes } from './access.ts';
import { actorSchema, createBody, csv, defined, labels, listQuery, priority, projectParams, status, taskParams, updateBody, uuid } from './schemas.ts';

export function registerTaskRoutes(rt: TaskRoutes): void {
  const { ctx, app, auth, service, member, userActor, taskFor, writableTaskFor, projectFor } = rt;

  app.get('/projects/:projectId/tasks', member, async (req) => {
    const project = await projectFor(req, routeParams(req, projectParams).projectId);
    const q = parseRequest(listQuery, req.query);
    const me = auth.user(req).id;
    const assignee = csv(q.assignee)?.map((a) => (a === 'me' ? `user:${me}` : a));
    const tasks = await service.listTasks(
      defined({ projectId: project.id, boardId: q.boardId, status: csv(q.status), assignee, labels: csv(q.label), source: csv(q.source), priority: csv(q.priority), q: q.q, limit: q.limit }),
    );
    return { tasks };
  });

  app.post('/', member, async (req, reply) => {
    const body = parseRequest(createBody, req.body);
    const project = await projectFor(req, body.projectId);
    if (project.archivedAt) throw projectArchived();
    const { startWorkflowId, ...rest } = body;
    const task = await service.createTask({ ...rest, orgId: project.orgId, ...(startWorkflowId ? { startWorkflowId } : {}) }, userActor(req));
    return reply.status(201).send({ task });
  });

  app.post('/from-conversation', member, async (req, reply) => {
    const body = parseRequest(
      z.object({
        projectId: uuid,
        boardId: uuid.optional(),
        messageId: uuid,
        includeThread: z.boolean().default(true),
        title: z.string().trim().max(500).optional(),
        description: z.string().max(100_000).optional(),
        assignee: actorSchema.nullable().optional(),
        labels: labels.optional(),
        priority: priority.optional(),
        startWorkflowId: uuid.optional(),
      }),
      req.body,
    );
    const project = await projectFor(req, body.projectId);
    if (project.archivedAt) throw projectArchived();
    const task = await service.createFromConversation(defined({ ...body, orgId: project.orgId }), userActor(req));
    return reply.status(201).send({ task });
  });

  app.get('/:taskId', member, async (req) => {
    const task = await taskFor(req, routeParams(req, taskParams).taskId);
    const viewerId = auth.user(req).id;
    const [comments, activity, columns, boards, linkInfo, conversation] = await Promise.all([
      service.listComments(task.id),
      service.listActivity(task.id),
      service.listColumns(task.projectId, task.boardId),
      service.listBoards(task.projectId),
      taskLinkInfo(ctx, task, viewerId),
      service.readConversation(task.id, { kind: 'person', userId: viewerId }),
    ]);
    return { task, comments, activity, columns, boards, key: await service.taskKey(task), conversation, linkInfo };
  });

  app.patch('/:taskId', member, async (req) => {
    const current = await writableTaskFor(req, routeParams(req, taskParams).taskId);
    const patch = parseRequest(updateBody, req.body);
    const task = await service.updateTask(current.id, defined(patch), userActor(req));
    return { task };
  });

  app.post('/:taskId/move', member, async (req) => {
    const current = await writableTaskFor(req, routeParams(req, taskParams).taskId);
    const body = parseRequest(z.object({ status, index: z.number().int().min(0).max(100_000).optional() }), req.body);
    const task = await service.moveTask(current.id, defined(body), userActor(req));
    return { task };
  });

  app.delete('/:taskId', member, async (req, reply) => {
    const current = await writableTaskFor(req, routeParams(req, taskParams).taskId);
    await service.deleteTask(current.id, userActor(req));
    return reply.status(204).send();
  });

  app.get('/:taskId/activity', member, async (req) => {
    const task = await taskFor(req, routeParams(req, taskParams).taskId);
    return { activity: await service.listActivity(task.id) };
  });

  app.post('/:taskId/assign-agent', member, async (req) => {
    const task = await writableTaskFor(req, routeParams(req, taskParams).taskId);
    const body = parseRequest(
      z.object({
        agentId: uuid,
        instruction: z.string().max(20_000).optional(),
        run: z.boolean().default(true),
        runnerTarget: z
          .string()
          .trim()
          .regex(/^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/, 'runner: server, my-device or device:<id>')
          .optional(),
        repoId: uuid.optional(),
        waitForMe: z.boolean().optional(),
      }),
      req.body,
    );
    const user = auth.user(req);
    return service.assignToAgent(task.id, { ...defined(body), actingUserId: user.id }, userActor(req));
  });

  app.post('/:taskId/run-workflow', member, async (req) => {
    const task = await writableTaskFor(req, routeParams(req, taskParams).taskId);
    const body = parseRequest(z.object({ workflowId: uuid }), req.body);
    return service.runWorkflow(task.id, body.workflowId, userActor(req));
  });
}
