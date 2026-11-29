import { z } from 'zod';
import type { Actor, Id, Task } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { notFound } from '../../sdk.ts';
import type { LinearBridge } from './linear-bridge.ts';
import type { TasksServiceImpl } from './service.ts';
import type { AssigneeOption } from './types.ts';

const uuid = z.string().uuid();
const priority = z.enum(['none', 'low', 'medium', 'high', 'urgent']);
const status = z.string().trim().min(1).max(40);

const actorSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('user'), id: uuid }), z.object({ kind: z.literal('agent'), id: uuid })]);

const linkSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), channelId: uuid, messageId: uuid }),
  z.object({ kind: z.literal('workflow_run'), runId: uuid }),
  z.object({ kind: z.literal('knowledge'), docId: uuid }),
  z.object({ kind: z.literal('url'), url: z.string().url().max(2000), title: z.string().max(200).optional() }),
]);

const labels = z.array(z.string().trim().min(1).max(40)).max(20);
const dueAt = z.string().datetime({ offset: true }).nullable();

const createBody = z.object({
  projectId: uuid,
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000).default(''),
  status: status.optional(),
  priority: priority.default('none'),
  assignee: actorSchema.nullable().default(null),
  labels: labels.default([]),
  links: z.array(linkSchema).max(50).default([]),
  dueAt: dueAt.default(null),
  startWorkflowId: uuid.optional(),
});

const updateBody = z
  .object({
    title: z.string().trim().min(1).max(500),
    description: z.string().max(100_000),
    status,
    priority,
    assignee: actorSchema.nullable(),
    labels,
    links: z.array(linkSchema).max(50),
    dueAt,
  })
  .partial();

const listQuery = z.object({
  status: z.string().optional(),
  assignee: z.string().optional(),
  label: z.string().optional(),
  source: z.string().optional(),
  priority: z.string().optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
});

const csv = (v: string | undefined) =>
  v
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

function defined<T extends Record<string, unknown>>(obj: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as never;
}

export function registerRoutes(ctx: ModuleContext, service: TasksServiceImpl, linear: LinearBridge): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };

  const userActor = (req: Parameters<typeof auth.user>[0]): Actor => ({ kind: 'user', id: auth.user(req).id });

  /** Load a task the current user may see (org membership). */
  async function taskFor(req: Parameters<typeof auth.user>[0], taskId: string): Promise<Task> {
    const id = uuid.parse(taskId);
    const task = await service.getTask(id);
    if (!task) throw notFound('Nie znaleziono zadania');
    await auth.assertOrgRole(auth.user(req).id, task.orgId);
    return task;
  }

  async function projectFor(req: Parameters<typeof auth.user>[0], projectId: string) {
    const id = uuid.parse(projectId);
    const project = await ctx.identity.getProject(id);
    if (!project) throw notFound('Nie znaleziono projektu');
    await auth.assertOrgRole(auth.user(req).id, project.orgId);
    return project;
  }

  // ---- board ---------------------------------------------------------------------------------

  app.get('/projects/:projectId/board', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    const [columns, tasks] = await Promise.all([service.listColumns(project.id), service.listTasks({ projectId: project.id, limit: 5000 })]);
    return { project: { id: project.id, name: project.name, slug: project.slug }, columns, tasks };
  });

  app.get('/projects/:projectId/tasks', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    const q = listQuery.parse(req.query);
    const me = auth.user(req).id;
    const assignee = csv(q.assignee)?.map((a) => (a === 'me' ? `user:${me}` : a));
    const tasks = await service.listTasks(
      defined({ projectId: project.id, status: csv(q.status), assignee, labels: csv(q.label), source: csv(q.source), priority: csv(q.priority), q: q.q, limit: q.limit }),
    );
    return { tasks };
  });

  app.get('/projects/:projectId/columns', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    return { columns: await service.listColumns(project.id) };
  });

  app.put('/projects/:projectId/columns', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    const body = z
      .object({
        columns: z
          .array(
            z.object({
              key: z.string().trim().max(40).nullable().optional(),
              name: z.string().trim().min(1).max(60),
              color: z
                .string()
                .regex(/^#[0-9a-fA-F]{6}$/)
                .nullable()
                .optional(),
              isDone: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(20),
        moveTo: z.string().trim().max(40).optional(),
      })
      .parse(req.body);
    const columns = await service.setColumns(project.id, body.columns, userActor(req), body.moveTo ? { moveTo: body.moveTo } : {});
    return { columns };
  });

  app.get('/projects/:projectId/labels', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    const rows = await ctx.db<{ label: string; count: number }[]>`
      SELECT label, count(*)::int AS count FROM tasks, unnest(labels) AS label WHERE project_id = ${project.id} GROUP BY label ORDER BY count DESC, label LIMIT 200`;
    return { labels: rows };
  });

  // ---- pickers -------------------------------------------------------------------------------

  app.get('/assignees', member, async (req) => {
    const org = auth.org(req);
    const members = await ctx.identity.listMembers(org.id);
    const users: AssigneeOption[] = members.map((m) => ({ kind: 'user', id: m.userId, name: m.user.name, avatar: m.user.avatarUrl }));
    let agents: AssigneeOption[] = [];
    const agentsService = ctx.services.optional('agents');
    if (agentsService) {
      try {
        agents = (await agentsService.listAgents(org.id)).map((a) => ({ kind: 'agent', id: a.id, name: a.name, avatar: a.avatar, status: a.status }));
      } catch (err) {
        ctx.log.warn({ err }, 'tasks: listAgents failed');
      }
    }
    return { users, agents, agentsAvailable: !!agentsService };
  });

  app.get('/workflows', member, async (req) => {
    const org = auth.org(req);
    const q = z.object({ projectId: uuid.optional() }).parse(req.query);
    const workflows = ctx.services.optional('workflows');
    if (!workflows) return { available: false, listable: false, workflows: [] };
    const defs = await workflows.listDefinitions(org.id, q.projectId ?? null);
    return {
      available: true,
      listable: true,
      workflows: defs
        .filter((d) => !q.projectId || !d.projectId || d.projectId === q.projectId)
        .map((d) => ({ id: d.id, name: d.name, description: d.description ?? '', projectId: d.projectId ?? null })),
    };
  });

  // ---- tasks ---------------------------------------------------------------------------------

  app.post('/', member, async (req, reply) => {
    const body = createBody.parse(req.body);
    const project = await projectFor(req, body.projectId);
    const { startWorkflowId, ...rest } = body;
    const task = await service.createTask({ ...rest, orgId: project.orgId, ...(startWorkflowId ? { startWorkflowId } : {}) }, userActor(req));
    return reply.status(201).send({ task });
  });

  app.post('/from-conversation', member, async (req, reply) => {
    const body = z
      .object({
        projectId: uuid,
        messageId: uuid,
        includeThread: z.boolean().default(true),
        title: z.string().trim().max(500).optional(),
        description: z.string().max(100_000).optional(),
        assignee: actorSchema.nullable().optional(),
        labels: labels.optional(),
        priority: priority.optional(),
        startWorkflowId: uuid.optional(),
      })
      .parse(req.body);
    const project = await projectFor(req, body.projectId);
    const task = await service.createFromConversation(defined({ ...body, orgId: project.orgId }), userActor(req));
    return reply.status(201).send({ task });
  });

  app.get('/:taskId', member, async (req) => {
    const task = await taskFor(req, (req.params as { taskId: string }).taskId);
    const [comments, activity, columns] = await Promise.all([service.listComments(task.id), service.listActivity(task.id), service.listColumns(task.projectId)]);
    return { task, comments, activity, columns, key: await service.taskKey(task) };
  });

  app.patch('/:taskId', member, async (req) => {
    const current = await taskFor(req, (req.params as { taskId: string }).taskId);
    const patch = updateBody.parse(req.body);
    const task = await service.updateTask(current.id, defined(patch), userActor(req));
    return { task };
  });

  app.post('/:taskId/move', member, async (req) => {
    const current = await taskFor(req, (req.params as { taskId: string }).taskId);
    const body = z.object({ status, index: z.number().int().min(0).max(100_000).optional() }).parse(req.body);
    const task = await service.moveTask(current.id, defined(body), userActor(req));
    return { task };
  });

  app.delete('/:taskId', member, async (req, reply) => {
    const current = await taskFor(req, (req.params as { taskId: string }).taskId);
    await service.deleteTask(current.id, userActor(req));
    return reply.status(204).send();
  });

  app.get('/:taskId/comments', member, async (req) => {
    const task = await taskFor(req, (req.params as { taskId: string }).taskId);
    return { comments: await service.listComments(task.id) };
  });

  app.post('/:taskId/comments', member, async (req, reply) => {
    const task = await taskFor(req, (req.params as { taskId: string }).taskId);
    const body = z.object({ body: z.string().trim().min(1).max(50_000) }).parse(req.body);
    const comment = await service.addComment(task.id, body.body, userActor(req));
    return reply.status(201).send({ comment });
  });

  app.patch('/:taskId/comments/:commentId', member, async (req) => {
    const params = req.params as { taskId: string; commentId: string };
    const task = await taskFor(req, params.taskId);
    const existing = await service.getComment(uuid.parse(params.commentId));
    if (!existing || existing.taskId !== task.id) throw notFound('Nie znaleziono komentarza');
    const body = z.object({ body: z.string().trim().min(1).max(50_000) }).parse(req.body);
    return { comment: await service.updateComment(existing.id, body.body, userActor(req)) };
  });

  app.delete('/:taskId/comments/:commentId', member, async (req, reply) => {
    const params = req.params as { taskId: string; commentId: string };
    const task = await taskFor(req, params.taskId);
    const existing = await service.getComment(uuid.parse(params.commentId));
    if (!existing || existing.taskId !== task.id) throw notFound('Nie znaleziono komentarza');
    await service.deleteComment(existing.id, userActor(req));
    return reply.status(204).send();
  });

  app.get('/:taskId/activity', member, async (req) => {
    const task = await taskFor(req, (req.params as { taskId: string }).taskId);
    return { activity: await service.listActivity(task.id) };
  });

  app.post('/:taskId/assign-agent', member, async (req) => {
    const task = await taskFor(req, (req.params as { taskId: string }).taskId);
    const body = z
      .object({
        agentId: uuid,
        instruction: z.string().max(20_000).optional(),
        run: z.boolean().default(true),
        runnerTarget: z
          .string()
          .trim()
          .regex(/^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/, 'runner: server, my-device albo device:<id>')
          .optional(),
      })
      .parse(req.body);
    const user = auth.user(req);
    return service.assignToAgent(task.id, { ...defined(body), actingUserId: user.id }, userActor(req));
  });

  app.post('/:taskId/run-workflow', member, async (req) => {
    const task = await taskFor(req, (req.params as { taskId: string }).taskId);
    const body = z.object({ workflowId: uuid }).parse(req.body);
    return service.runWorkflow(task.id, body.workflowId, userActor(req));
  });

  // ---- linear --------------------------------------------------------------------------------

  app.get('/linear/status', member, async (req) => ({ status: await linear.status(auth.org(req).id) }));

  app.post('/linear/sync', admin, async (req) => {
    const orgId: Id = auth.org(req).id;
    const result = await linear.syncOrg(orgId);
    return { result, status: await linear.status(orgId) };
  });
}
