import { z } from 'zod';
import { answerChoiceBodySchema } from '@hive/contracts';
import { forbidden, routeParams, sm, parseRequest, requirePersonInApp } from '../../../sdk.ts';
import { idParam, uuid, type ChatRoutes } from './context.ts';

const taskBody = z.object({
  projectId: uuid,
  boardId: uuid.optional(),
  title: z.string().trim().max(200).optional(),
  description: z.string().max(20_000).optional(),
  includeThread: z.boolean().default(true),
  priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
  assignee: z
    .object({ kind: z.enum(['user', 'agent']), id: uuid })
    .nullable()
    .optional(),
  startWorkflowId: uuid.optional(),
});

const knowledgeBody = z.object({
  scope: z.enum(['org', 'project', 'user']).default('org'),
  projectId: uuid.optional(),
  title: z.string().trim().max(200).optional(),
  note: z.string().max(10_000).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  includeThread: z.boolean().default(true),
  type: z.enum(['note', 'prd', 'adr', 'acceptance_criteria']).optional(),
});

export function registerMessageActionRoutes(rt: ChatRoutes): void {
  const { ctx, chat, runner, actions, choices, member, loadMessage } = rt;
  const { app, auth } = ctx;

  app.post('/messages/:id/reactions', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadMessage(user.id, org.id, id);
    const { emoji } = parseRequest(z.object({ emoji: z.string().min(1).max(64) }), req.body);
    return { reactions: await chat.toggleReaction(user.id, id, emoji) };
  });

  app.post('/messages/:id/cancel', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const { access } = await loadMessage(user.id, org.id, id);
    if (!access.canWrite) throw forbidden(sm('cannotStopReply'));
    return { cancelled: await runner.cancel(id) };
  });

  app.post('/messages/:id/choice', member, async (req, reply) => {
    const org = auth.org(req);
    const user = requirePersonInApp(auth.user(req));
    const { id } = routeParams(req, idParam);
    await loadMessage(user.id, org.id, id);
    const body = parseRequest(answerChoiceBodySchema, req.body);
    const result = await choices.answer(user.id, id, { keys: body.keys, ...(body.other ? { other: body.other } : {}) });
    reply.code(201);
    return { message: result.card, reply: result.reply };
  });

  app.get('/task-options', member, async (req) => actions.taskOptions(auth.org(req).id));

  app.get('/task-boards', member, async (req) => {
    const q = parseRequest(z.object({ projectId: uuid.optional() }), req.query);
    return actions.taskBoards({ orgId: auth.org(req).id, ...(q.projectId ? { projectId: q.projectId } : {}) });
  });

  app.post('/messages/:id/task', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const body = parseRequest(taskBody, req.body);
    const task = await actions.createTask({
      userId: user.id,
      orgId: org.id,
      messageId: id,
      projectId: body.projectId,
      ...(body.boardId ? { boardId: body.boardId } : {}),
      includeThread: body.includeThread,
      ...(body.title ? { title: body.title } : {}),
      ...(body.description ? { description: body.description } : {}),
      ...(body.priority ? { priority: body.priority } : {}),
      ...(body.assignee ? { assignee: body.assignee } : {}),
      ...(body.startWorkflowId ? { startWorkflowId: body.startWorkflowId } : {}),
    });
    reply.code(201);
    return { task };
  });

  app.post('/messages/:id/knowledge', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const body = parseRequest(knowledgeBody, req.body);
    const doc = await actions.saveToKnowledge({
      userId: user.id,
      orgId: org.id,
      messageId: id,
      scope: body.scope,
      includeThread: body.includeThread,
      ...(body.projectId ? { projectId: body.projectId } : {}),
      ...(body.title ? { title: body.title } : {}),
      ...(body.note ? { note: body.note } : {}),
      ...(body.tags ? { tags: body.tags } : {}),
      ...(body.type ? { type: body.type } : {}),
    });
    reply.code(201);
    return { doc };
  });
}
