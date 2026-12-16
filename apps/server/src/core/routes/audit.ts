import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CoreRoutesDeps } from './deps.ts';
import { parseRequest } from '../errors.ts';

export function registerAuditRoute(app: FastifyInstance, deps: CoreRoutesDeps): void {
  const { db, auth } = deps;

  app.get('/api/audit', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const { limit } = parseRequest(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    const entries = await db`
      SELECT id, org_id, actor_kind, actor_id, action, target, data, created_at FROM audit_log
      WHERE org_id = ${auth.org(req).id} ORDER BY created_at DESC LIMIT ${limit}`;
    return { entries };
  });
}
