import { z } from 'zod';
import type { Actor, Id, Task } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { forbidden, notFound, sm } from '../../sdk.ts';
import type { LinearBridge } from './linear-bridge.ts';
import type { TasksServiceImpl } from './service.ts';
import type { AssigneeOption, TaskColumn } from './types.ts';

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
  boardId: uuid.optional(),
  repoId: uuid.nullable().optional(),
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
    boardId: uuid,
    repoId: uuid.nullable(),
  })
  .partial();

const boardFields = {
  name: z.string().trim().min(1).max(80),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  description: z.string().max(2000),
  team: z.string().trim().max(80).nullable(),
  defaultRepoIds: z.array(uuid).max(20),
  /** PLQ-456: Linear team key (ENG) or id; null or "" unlinks */
  linearTeam: z.string().trim().max(64).nullable(),
};
const boardCreateBody = z
  .object({ ...boardFields, copyColumnsFrom: uuid.nullable() })
  .partial({ slug: true, description: true, team: true, defaultRepoIds: true, linearTeam: true, copyColumnsFrom: true });
const boardUpdateBody = z.object({ ...boardFields, isDefault: z.literal(true) }).partial();
/** `board`: a board id, or 'all' (every board of the project); absent = the default board */
const boardQuery = z.object({ board: z.union([uuid, z.literal('all')]).optional() });
const columnsQuery = z.object({ boardId: uuid.optional() });

const listQuery = z.object({
  boardId: uuid.optional(),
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

/** Columns of several boards merged by key: first board's order, then keys only later boards have. */
export function unionColumns(lists: TaskColumn[][]): TaskColumn[] {
  const seen = new Set<string>();
  const out: TaskColumn[] = [];
  for (const list of lists)
    for (const c of list) {
      if (seen.has(c.key)) continue;
      seen.add(c.key);
      out.push(c);
    }
  return out;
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
    if (!task) throw notFound(sm('taskNotFound'));
    await auth.assertOrgRole(auth.user(req).id, task.orgId);
    return task;
  }

  async function projectFor(req: Parameters<typeof auth.user>[0], projectId: string) {
    const id = uuid.parse(projectId);
    const project = await ctx.identity.getProject(id);
    if (!project) throw notFound(sm('projectNotFound'));
    await auth.assertOrgRole(auth.user(req).id, project.orgId);
    return project;
  }

  // ---- board ---------------------------------------------------------------------------------

  async function boardFor(projectId: Id, boardId: string) {
    const board = await service.getBoard(uuid.parse(boardId));
    if (!board || board.projectId !== projectId) throw notFound(sm('boardNotFound'));
    return board;
  }

  /**
   * One board (default when `board` is absent, so older clients keep working) or every board
   * (`board=all`: `columns` are the union of the boards' columns by key, in board order).
   * `boardColumns` always carries the columns of every board (create dialog, moving between boards).
   */
  app.get('/projects/:projectId/board', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    const q = boardQuery.parse(req.query);
    const boards = await service.listBoards(project.id);
    const all = q.board === 'all';
    const board = all ? null : q.board ? boards.find((b) => b.id === q.board) : (boards.find((b) => b.isDefault) ?? boards[0]);
    if (!all && !board) throw notFound(sm('boardNotFound'));
    const lists = await Promise.all(boards.map((b) => service.listColumns(project.id, b.id)));
    const boardColumns = Object.fromEntries(boards.map((b, i) => [b.id, lists[i]!]));
    const columns = board ? boardColumns[board.id]! : unionColumns(lists);
    const tasks = await service.listTasks({ projectId: project.id, ...(board ? { boardId: board.id } : {}), limit: 5000 });
    const counts = await ctx.db<{ boardId: Id; n: number }[]>`SELECT board_id, count(*)::int AS n FROM tasks WHERE project_id = ${project.id} GROUP BY board_id`;
    const boardCounts = Object.fromEntries(boards.map((b) => [b.id, counts.find((c) => c.boardId === b.id)?.n ?? 0]));
    return { project: { id: project.id, name: project.name, slug: project.slug }, board: board ?? null, boards, columns, boardColumns, boardCounts, tasks };
  });

  // ---- boards (D36) --------------------------------------------------------------------------

  app.get('/projects/:projectId/boards', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    return { boards: await service.listBoards(project.id) };
  });

  app.post('/projects/:projectId/boards', member, async (req, reply) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    const body = boardCreateBody.parse(req.body);
    const board = await service.createBoard(project.id, defined(body), userActor(req));
    return reply.status(201).send({ board, boards: await service.listBoards(project.id) });
  });

  app.put('/projects/:projectId/boards/order', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    const body = z.object({ boardIds: z.array(uuid).min(1).max(50) }).parse(req.body);
    return { boards: await service.reorderBoards(project.id, body.boardIds, userActor(req)) };
  });

  app.patch('/projects/:projectId/boards/:boardId', member, async (req) => {
    const params = req.params as { projectId: string; boardId: string };
    const project = await projectFor(req, params.projectId);
    const current = await boardFor(project.id, params.boardId);
    const board = await service.updateBoard(current.id, defined(boardUpdateBody.parse(req.body)), userActor(req));
    return { board, boards: await service.listBoards(project.id) };
  });

  // deleting moves the board's tasks (they keep their numbers), so it is an admin action
  app.delete('/projects/:projectId/boards/:boardId', admin, async (req) => {
    const params = req.params as { projectId: string; boardId: string };
    const project = await projectFor(req, params.projectId);
    const current = await boardFor(project.id, params.boardId);
    const q = z.object({ moveTo: uuid.optional() }).parse(req.query);
    const result = await service.deleteBoard(current.id, defined(q), userActor(req));
    return { ...result, boards: await service.listBoards(project.id) };
  });

  // ---- PLQ-459 (D36): a channel's default board -----------------------------------------------

  /** A channel the current user can read; `canManage` = channel owner or org admin. */
  async function channelFor(req: Parameters<typeof auth.user>[0], channelId: string) {
    const id = uuid.parse(channelId);
    const chat = ctx.services.chat;
    const channel = await chat.getChannel(id);
    const userId = auth.user(req).id;
    if (!channel || !(await chat.canRead(userId, id))) throw notFound(sm('channelNotFound'));
    await auth.assertOrgRole(userId, channel.orgId);
    const canManage = channel.kind !== 'dm' && channel.kind !== 'group_dm' && !channel.archivedAt && ((await chat.canManage?.(userId, id)) ?? false);
    return { channel, canManage };
  }

  app.get('/channels/:channelId/board', member, async (req) => {
    const { channel, canManage } = await channelFor(req, (req.params as { channelId: string }).channelId);
    return { channelBoard: await service.getChannelBoard(channel.id), canManage };
  });

  app.put('/channels/:channelId/board', member, async (req) => {
    const { channel, canManage } = await channelFor(req, (req.params as { channelId: string }).channelId);
    if (!canManage) throw forbidden(sm('defaultBoardChannelChangedOwnerAdmin'));
    const body = z.object({ boardId: uuid.nullable() }).parse(req.body);
    return { channelBoard: await service.setChannelBoard(channel.id, body.boardId, userActor(req)), canManage };
  });

  app.get('/projects/:projectId/tasks', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    const q = listQuery.parse(req.query);
    const me = auth.user(req).id;
    const assignee = csv(q.assignee)?.map((a) => (a === 'me' ? `user:${me}` : a));
    const tasks = await service.listTasks(
      defined({ projectId: project.id, boardId: q.boardId, status: csv(q.status), assignee, labels: csv(q.label), source: csv(q.source), priority: csv(q.priority), q: q.q, limit: q.limit }),
    );
    return { tasks };
  });

  app.get('/projects/:projectId/columns', member, async (req) => {
    const project = await projectFor(req, (req.params as { projectId: string }).projectId);
    const q = columnsQuery.parse(req.query);
    return { columns: await service.listColumns(project.id, q.boardId) };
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
        boardId: uuid.optional(),
      })
      .parse(req.body);
    const boardId = body.boardId ?? columnsQuery.parse(req.query).boardId;
    const columns = await service.setColumns(project.id, body.columns, userActor(req), defined({ moveTo: body.moveTo, boardId }));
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
        boardId: uuid.optional(),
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
    const [comments, activity, columns, boards] = await Promise.all([
      service.listComments(task.id),
      service.listActivity(task.id),
      service.listColumns(task.projectId, task.boardId),
      service.listBoards(task.projectId),
    ]);
    return { task, comments, activity, columns, boards, key: await service.taskKey(task) };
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
    if (!existing || existing.taskId !== task.id) throw notFound(sm('commentNotFound'));
    const body = z.object({ body: z.string().trim().min(1).max(50_000) }).parse(req.body);
    return { comment: await service.updateComment(existing.id, body.body, userActor(req)) };
  });

  app.delete('/:taskId/comments/:commentId', member, async (req, reply) => {
    const params = req.params as { taskId: string; commentId: string };
    const task = await taskFor(req, params.taskId);
    const existing = await service.getComment(uuid.parse(params.commentId));
    if (!existing || existing.taskId !== task.id) throw notFound(sm('commentNotFound'));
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
          .regex(/^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/, 'runner: server, my-device or device:<id>')
          .optional(),
        repoId: uuid.optional(),
        /** PLQ-617 (D67 b1): "Wait for me" after the run ends */
        waitForMe: z.boolean().optional(),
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
