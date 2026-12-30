import { z } from 'zod';
import { routeParams, parseRequest } from '../../../sdk.ts';
import type { TaskRoutes } from './access.ts';
import { columnsQuery, defined, projectParams, uuid } from './schemas.ts';

export function registerColumnRoutes(rt: TaskRoutes): void {
  const { ctx, app, service, member, userActor, projectFor } = rt;

  app.get('/projects/:projectId/columns', member, async (req) => {
    const project = await projectFor(req, routeParams(req, projectParams).projectId);
    const q = parseRequest(columnsQuery, req.query);
    return { columns: await service.listColumns(project.id, q.boardId) };
  });

  app.put('/projects/:projectId/columns', member, async (req) => {
    const project = await projectFor(req, routeParams(req, projectParams).projectId);
    const body = parseRequest(
      z.object({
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
      }),
      req.body,
    );
    const boardId = body.boardId ?? parseRequest(columnsQuery, req.query).boardId;
    const columns = await service.setColumns(project.id, body.columns, userActor(req), defined({ moveTo: body.moveTo, boardId }));
    return { columns };
  });

  app.get('/projects/:projectId/labels', member, async (req) => {
    const project = await projectFor(req, routeParams(req, projectParams).projectId);
    const rows = await ctx.db<{ label: string; count: number }[]>`
      SELECT label, count(*)::int AS count FROM tasks, unnest(labels) AS label WHERE project_id = ${project.id} AND NOT source_hidden GROUP BY label ORDER BY count DESC, label LIMIT 200`;
    return { labels: rows };
  });
}
