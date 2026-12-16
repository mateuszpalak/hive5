import { z } from 'zod';
import { notFound, routeParams, sm, parseRequest } from '../../../sdk.ts';
import type { TaskRoutes } from './access.ts';
import { commentParams, taskParams } from './schemas.ts';

export function registerCommentRoutes(rt: TaskRoutes): void {
  const { app, service, member, userActor, taskFor, writableTaskFor } = rt;

  app.get('/:taskId/comments', member, async (req) => {
    const task = await taskFor(req, routeParams(req, taskParams).taskId);
    return { comments: await service.listComments(task.id) };
  });

  app.post('/:taskId/comments', member, async (req, reply) => {
    const task = await writableTaskFor(req, routeParams(req, taskParams).taskId);
    const body = parseRequest(z.object({ body: z.string().trim().min(1).max(50_000) }), req.body);
    const comment = await service.addComment(task.id, body.body, userActor(req));
    return reply.status(201).send({ comment });
  });

  app.patch('/:taskId/comments/:commentId', member, async (req) => {
    const params = routeParams(req, commentParams);
    const task = await writableTaskFor(req, params.taskId);
    const existing = await service.getComment(params.commentId);
    if (!existing || existing.taskId !== task.id) throw notFound(sm('commentNotFound'));
    const body = parseRequest(z.object({ body: z.string().trim().min(1).max(50_000) }), req.body);
    return { comment: await service.updateComment(existing.id, body.body, userActor(req)) };
  });

  app.delete('/:taskId/comments/:commentId', member, async (req, reply) => {
    const params = routeParams(req, commentParams);
    const task = await writableTaskFor(req, params.taskId);
    const existing = await service.getComment(params.commentId);
    if (!existing || existing.taskId !== task.id) throw notFound(sm('commentNotFound'));
    await service.deleteComment(existing.id, userActor(req));
    return reply.status(204).send();
  });
}
