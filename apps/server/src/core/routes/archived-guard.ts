import type { FastifyInstance } from 'fastify';
import { projectArchived } from '../errors.ts';
import type { Identity } from '../identity.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function registerArchivedProjectGuard(app: FastifyInstance, identity: Identity): void {
  app.addHook('preHandler', async (req) => {
    if (!WRITE_METHODS.has(req.method) || !req.user) return;
    const params = (req.params ?? {}) as Record<string, unknown>;
    const route = req.routeOptions.url ?? '';
    const raw = params['projectId'] ?? (route.startsWith('/api/projects/:id/') ? params['id'] : undefined);
    if (typeof raw !== 'string' || !UUID_RE.test(raw)) return;
    const project = await identity.getProject(raw);
    if (!project?.archivedAt) return;
    if (!(await identity.getOrgRole(req.user.id, project.orgId))) return;
    throw projectArchived();
  });
}
