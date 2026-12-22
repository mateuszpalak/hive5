import { isUuid } from '@hive/contracts';
import type { FastifyInstance } from 'fastify';
import { projectArchived } from '../errors.ts';
import type { Identity } from '../identity.ts';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function registerArchivedProjectGuard(app: FastifyInstance, identity: Identity): void {
  app.addHook('preHandler', async (req) => {
    if (!WRITE_METHODS.has(req.method) || !req.user) return;
    const params = (req.params ?? {}) as Record<string, unknown>;
    const route = req.routeOptions.url ?? '';
    const raw = params['projectId'] ?? (route.startsWith('/api/projects/:id/') ? params['id'] : undefined);
    if (!isUuid(raw)) return;
    const project = await identity.getProject(raw);
    if (!project?.archivedAt) return;
    if (!(await identity.getOrgRole(req.user.id, project.orgId))) return;
    throw projectArchived();
  });
}
