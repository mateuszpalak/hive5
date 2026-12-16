import { createProjectRepoBodySchema, updateProjectRepoBodySchema, type Project, type ProjectReposResponse } from '@hive/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { notFound, parseRequest } from '../errors.ts';
import type { ProjectRepos, RepoChange } from '../project-repos.ts';
import { routeParams } from '../route-params.ts';
import { idParams, uuid, type CoreRoutesDeps } from './deps.ts';

const repoIdParams = z.object({ repoId: uuid });

export function registerProjectRepoRoutes(app: FastifyInstance, deps: CoreRoutesDeps, projectRepos: ProjectRepos): void {
  const { db, auth, identity, bus } = deps;

  const announceRepos = async (change: RepoChange) => {
    await bus.emit('project.updated', { project: change.project }, { audience: { org: change.project.orgId } });
    await bus.emit('project.repos.updated', { orgId: change.project.orgId, projectId: change.project.id, repos: change.repos }, { audience: { org: change.project.orgId } });
  };

  const projectFor = async (req: { params: unknown }, userId: string, role: 'member' | 'admin'): Promise<Project> => {
    const { id } = routeParams(req, idParams);
    const project = await identity.getProject(id);
    if (!project) throw notFound();
    await auth.assertOrgRole(userId, project.orgId, role);
    return project;
  };

  app.get('/api/repos', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<ProjectReposResponse> => {
    return { repos: await identity.listOrgRepos(auth.org(req).id) };
  });

  app.get('/api/projects/:id/repos', { preHandler: auth.requireUser }, async (req): Promise<ProjectReposResponse> => {
    const project = await projectFor(req, auth.user(req).id, 'member');
    return { repos: await identity.listProjectRepos(project.id) };
  });

  app.post('/api/projects/:id/repos', { preHandler: auth.requireUser }, async (req, reply) => {
    const user = auth.user(req);
    const project = await projectFor(req, user.id, 'admin');
    const body = parseRequest(createProjectRepoBodySchema, req.body);
    const change = await projectRepos.create(project, body);
    await writeAudit(db, {
      orgId: project.orgId,
      actor: { kind: 'user', id: user.id },
      action: 'project.repo.created',
      target: change.repo.id,
      data: { projectId: project.id, slug: change.repo.slug },
      ip: req.ip,
    });
    await announceRepos(change);
    return reply.status(201).send({ repo: change.repo, repos: change.repos });
  });

  app.patch('/api/projects/:id/repos/:repoId', { preHandler: auth.requireUser }, async (req) => {
    const user = auth.user(req);
    const project = await projectFor(req, user.id, 'admin');
    const { repoId } = routeParams(req, repoIdParams);
    const body = parseRequest(updateProjectRepoBodySchema, req.body);
    const change = await projectRepos.update(project, repoId, body);
    await writeAudit(db, {
      orgId: project.orgId,
      actor: { kind: 'user', id: user.id },
      action: 'project.repo.updated',
      target: repoId,
      data: { projectId: project.id, keys: Object.keys(body) },
      ip: req.ip,
    });
    await announceRepos(change);
    return { repo: change.repo, repos: change.repos };
  });

  app.delete('/api/projects/:id/repos/:repoId', { preHandler: auth.requireUser }, async (req) => {
    const user = auth.user(req);
    const project = await projectFor(req, user.id, 'admin');
    const { repoId } = routeParams(req, repoIdParams);
    const change = await projectRepos.remove(project, repoId);
    await writeAudit(db, {
      orgId: project.orgId,
      actor: { kind: 'user', id: user.id },
      action: 'project.repo.deleted',
      target: repoId,
      data: { projectId: project.id, slug: change.repo.slug },
      ip: req.ip,
    });
    await announceRepos(change);
    return { repos: change.repos };
  });
}
