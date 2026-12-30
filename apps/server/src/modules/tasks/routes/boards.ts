import { z } from 'zod';
import type { Id } from '@hive/contracts';
import { notFound, routeParams, sm, parseRequest } from '../../../sdk.ts';
import type { TaskColumn } from '../types.ts';
import type { TaskRoutes } from './access.ts';
import { boardCreateBody, boardParams, boardQuery, boardUpdateBody, defined, projectParams, uuid } from './schemas.ts';

function unionColumns(lists: TaskColumn[][]): TaskColumn[] {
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

export function registerBoardRoutes(rt: TaskRoutes): void {
  const { ctx, app, service, member, admin, userActor, projectFor, boardFor } = rt;

  app.get('/projects/:projectId/board', member, async (req) => {
    const project = await projectFor(req, routeParams(req, projectParams).projectId);
    const q = parseRequest(boardQuery, req.query);
    const boards = await service.listBoards(project.id);
    const all = q.board === 'all';
    const board = all ? null : q.board ? boards.find((b) => b.id === q.board) : (boards.find((b) => b.isDefault) ?? boards[0]);
    if (!all && !board) throw notFound(sm('boardNotFound'));
    const lists = await Promise.all(boards.map((b) => service.listColumns(project.id, b.id)));
    const boardColumns = Object.fromEntries(boards.map((b, i) => [b.id, lists[i]!]));
    const columns = board ? boardColumns[board.id]! : unionColumns(lists);
    const tasks = await service.listTasks({ projectId: project.id, ...(board ? { boardId: board.id } : {}), limit: 5000 });
    const counts = await ctx.db<{ boardId: Id; n: number }[]>`SELECT board_id, count(*)::int AS n FROM tasks WHERE project_id = ${project.id} AND NOT source_hidden GROUP BY board_id`;
    const boardCounts = Object.fromEntries(boards.map((b) => [b.id, counts.find((c) => c.boardId === b.id)?.n ?? 0]));
    return { project: { id: project.id, name: project.name, slug: project.slug }, board: board ?? null, boards, columns, boardColumns, boardCounts, tasks };
  });

  app.get('/projects/:projectId/boards', member, async (req) => {
    const project = await projectFor(req, routeParams(req, projectParams).projectId);
    return { boards: await service.listBoards(project.id) };
  });

  app.post('/projects/:projectId/boards', member, async (req, reply) => {
    const project = await projectFor(req, routeParams(req, projectParams).projectId);
    const body = parseRequest(boardCreateBody, req.body);
    const board = await service.createBoard(project.id, defined(body), userActor(req));
    return reply.status(201).send({ board, boards: await service.listBoards(project.id) });
  });

  app.put('/projects/:projectId/boards/order', member, async (req) => {
    const project = await projectFor(req, routeParams(req, projectParams).projectId);
    const body = parseRequest(z.object({ boardIds: z.array(uuid).min(1).max(50) }), req.body);
    return { boards: await service.reorderBoards(project.id, body.boardIds, userActor(req)) };
  });

  app.patch('/projects/:projectId/boards/:boardId', member, async (req) => {
    const params = routeParams(req, boardParams);
    const project = await projectFor(req, params.projectId);
    const current = await boardFor(project.id, params.boardId);
    const board = await service.updateBoard(current.id, defined(parseRequest(boardUpdateBody, req.body)), userActor(req));
    return { board, boards: await service.listBoards(project.id) };
  });

  app.delete('/projects/:projectId/boards/:boardId', admin, async (req) => {
    const params = routeParams(req, boardParams);
    const project = await projectFor(req, params.projectId);
    const current = await boardFor(project.id, params.boardId);
    const q = parseRequest(z.object({ moveTo: uuid.optional() }), req.query);
    const result = await service.deleteBoard(current.id, defined(q), userActor(req));
    return { ...result, boards: await service.listBoards(project.id) };
  });
}
