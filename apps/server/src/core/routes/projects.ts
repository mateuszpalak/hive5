import { createProjectBodySchema, updateProjectBodySchema, type Project, type ProjectsResponse, sm } from '@hive/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { badRequest, conflict, forbidden, HttpError, notFound, parseRequest } from '../errors.ts';
import { assertSettingsSize, slugify } from '../identity.ts';
import type { ProjectRepos } from '../project-repos.ts';
import { routeParams } from '../route-params.ts';
import { idParams, type CoreRoutesDeps } from './deps.ts';

const PROJECT_COLS = 'id, org_id, name, slug, description, settings, created_at, archived_at';

export function registerProjectRoutes(app: FastifyInstance, deps: CoreRoutesDeps, projectRepos: ProjectRepos): void {
  const { db, auth, identity, bus } = deps;

  app.get('/api/projects', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<ProjectsResponse> => {
    const { archived } = parseRequest(z.object({ archived: z.enum(['0', '1']).default('0') }), req.query);
    const org = auth.org(req);
    const projects = await db.unsafe<Project[]>(`SELECT ${PROJECT_COLS} FROM projects WHERE org_id = $1 ${archived === '1' ? '' : 'AND archived_at IS NULL'} ORDER BY name`, [org.id]);
    return { projects };
  });

  app.post('/api/projects', { preHandler: auth.requireOrgRole('member') }, async (req, reply) => {
    const body = parseRequest(createProjectBodySchema, req.body);
    const org = auth.org(req);
    const user = auth.user(req);
    if (org.role === 'member' && Object.keys(body.settings).length > 0) throw forbidden(sm('onlyAdminProjectRepository'));
    assertSettingsSize(body.settings);
    const slug = body.slug ?? slugify(body.name);
    const created = await db.begin(async (tx) => {
      const rows = await tx<Project[]>`
        INSERT INTO projects (org_id, name, slug, description, settings)
        VALUES (${org.id}, ${body.name}, ${slug}, ${body.description}, ${tx.json(body.settings as never)})
        ON CONFLICT (org_id, slug) DO NOTHING
        RETURNING id, org_id, name, slug, description, settings, created_at, archived_at`;
      const inserted = rows[0];
      if (!inserted) return null;
      const change = await projectRepos.syncFromSettings(tx, inserted, body.settings);
      return { project: change?.project ?? inserted, change };
    });
    if (!created) throw conflict(sm('projectIdentifierAlreadyExists', { slug }));
    const { project } = created;
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'project.created', target: project.id, ip: req.ip });
    await bus.emit('project.created', { project, createdBy: user.id }, { audience: { org: org.id } });
    if (created.change) await bus.emit('project.repos.updated', { orgId: org.id, projectId: project.id, repos: created.change.repos }, { audience: { org: org.id } });
    return reply.status(201).send({ project });
  });

  app.get('/api/projects/:id', { preHandler: auth.requireUser }, async (req) => {
    const { id } = routeParams(req, idParams);
    const project = await identity.getProject(id);
    if (!project) throw notFound();
    await auth.assertOrgRole(auth.user(req).id, project.orgId, 'member');
    return { project };
  });

  app.patch('/api/projects/:id', { preHandler: auth.requireUser }, async (req) => {
    const { id } = routeParams(req, idParams);
    const body = parseRequest(updateProjectBodySchema, req.body);
    const existing = await identity.getProject(id);
    if (!existing) throw notFound();
    const user = auth.user(req);
    await auth.assertOrgRole(user.id, existing.orgId, 'admin');
    if (Object.keys(body).length === 0) throw badRequest(sm('noChanges'));
    const settings = body.settings ? { ...existing.settings, ...body.settings } : existing.settings;
    if (body.settings) assertSettingsSize(settings);
    const { project, change } = await db.begin(async (tx) => {
      const [row] = await tx<Project[]>`
        UPDATE projects SET
          name = ${body.name ?? existing.name},
          description = ${body.description ?? existing.description},
          settings = ${tx.json(settings as never)},
          archived_at = ${body.archived === undefined ? existing.archivedAt : body.archived ? new Date().toISOString() : null}
        WHERE id = ${id}
        RETURNING id, org_id, name, slug, description, settings, created_at, archived_at`;
      const synced = body.settings ? await projectRepos.syncFromSettings(tx, row!, body.settings) : null;
      return { project: synced?.project ?? row!, change: synced };
    });
    await writeAudit(db, { orgId: existing.orgId, actor: { kind: 'user', id: user.id }, action: 'project.updated', target: id, ip: req.ip });
    await bus.emit('project.updated', { project }, { audience: { org: existing.orgId } });
    if (change) await bus.emit('project.repos.updated', { orgId: existing.orgId, projectId: id, repos: change.repos }, { audience: { org: existing.orgId } });
    return { project };
  });

  app.delete('/api/projects/:id', { preHandler: auth.requireUser }, async (req) => {
    const { id } = routeParams(req, idParams);
    const existing = await identity.getProject(id);
    if (!existing) throw notFound();
    const user = auth.user(req);
    await auth.assertOrgRole(user.id, existing.orgId, 'admin');
    const notArchived = () => new HttpError(409, 'project_not_archived', sm('projectNotArchived'));
    if (!existing.archivedAt) throw notArchived();
    const afterCommit = await db.begin(async (tx) => {
      const [locked] = await tx<{ archivedAt: string | null }[]>`SELECT archived_at FROM projects WHERE id = ${id} FOR UPDATE`;
      if (!locked) throw notFound();
      if (!locked.archivedAt) throw notArchived();
      const after = deps.projectDeletion ? await deps.projectDeletion.run(tx, existing) : null;
      await tx`DELETE FROM projects WHERE id = ${id}`;
      return after;
    });
    await writeAudit(db, { orgId: existing.orgId, actor: { kind: 'user', id: user.id }, action: 'project.deleted', target: id, ip: req.ip });
    await bus.emit('project.deleted', { orgId: existing.orgId, projectId: id }, { audience: { org: existing.orgId } });
    if (afterCommit) await afterCommit();
    return { ok: true };
  });
}
