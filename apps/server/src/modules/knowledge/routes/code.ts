import { z } from 'zod';
import { badRequest, notFound, routeParams, sm, parseRequest } from '../../../sdk.ts';
import type { KnowledgeRoutes } from './access.ts';
import { projectParams, repoParams, searchOptions, uuid } from './schemas.ts';

export function registerCodeRoutes(rt: KnowledgeRoutes): void {
  const { app, auth, k, member, admin, me } = rt;
  const { orgRepo, primaryRepo, setRepoEnabled, syncRepo } = codeRepos(rt);
  const isAdmin = (role: string) => role === 'owner' || role === 'admin';

  app.get('/code', member, async (req) => {
    const org = auth.org(req);
    return k.code.overview(org.id, isAdmin(org.role));
  });

  app.put('/code/repos/:repoId', admin, async (req) => setRepoEnabled(req, await orgRepo(auth.org(req).id, routeParams(req, repoParams).repoId)));

  app.post('/code/repos/:repoId/sync', admin, async (req) => syncRepo(await orgRepo(auth.org(req).id, routeParams(req, repoParams).repoId)));

  app.put('/code/:projectId', admin, async (req) => setRepoEnabled(req, await primaryRepo(auth.org(req).id, routeParams(req, projectParams).projectId)));

  app.post('/code/:projectId/sync', admin, async (req) => syncRepo(await primaryRepo(auth.org(req).id, routeParams(req, projectParams).projectId)));

  app.get('/code/search', member, async (req) => {
    const q = parseRequest(
      z
        .object({
          q: z.string().max(300).default(''),
          projectId: uuid.optional(),
          repoId: uuid.optional(),
          repo: z.string().trim().max(200).optional(),
          language: z.string().max(40).optional(),
          path: z.string().max(300).optional(),
          limit: z.coerce.number().int().min(1).max(50).optional(),
        })
        .merge(searchOptions),
      req.query,
    );
    return k.code.search({
      orgId: auth.org(req).id,
      viewer: me(req),
      query: q.q,
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.repoId ? { repoId: q.repoId } : {}),
      ...(q.repo ? { repo: q.repo } : {}),
      ...(q.language ? { language: q.language } : {}),
      ...(q.path ? { pathPrefix: q.path } : {}),
      ...(q.limit ? { limit: q.limit } : {}),
      ...(q.mode ? { mode: q.mode } : {}),
    });
  });

  app.get('/code/file', member, async (req) => {
    const q = parseRequest(
      z.object({
        projectId: uuid.optional(),
        repoId: uuid.optional(),
        repo: z.string().trim().max(200).optional(),
        path: z.string().min(1).max(1000),
        start: z.coerce.number().int().min(1).optional(),
        end: z.coerce.number().int().min(1).optional(),
      }),
      req.query,
    );
    const file = await k.code.read({
      orgId: auth.org(req).id,
      viewer: me(req),
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.repoId ? { repoId: q.repoId } : {}),
      ...(q.repo ? { repo: q.repo } : {}),
      path: q.path,
      ...(q.start ? { startLine: q.start } : {}),
      ...(q.end ? { endLine: q.end } : {}),
    });
    if (!file) throw notFound(sm('fileNotCodeIndex'));
    return { file };
  });
}

function codeRepos(rt: KnowledgeRoutes) {
  const { ctx, auth, k } = rt;
  const orgProject = async (orgId: string, projectId: string) => {
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== orgId) throw notFound(sm('projectDoesNotExist'));
    return project;
  };
  const orgRepo = async (orgId: string, repoId: string) => {
    const repo = await k.code.loadRepo(repoId);
    if (!repo || repo.orgId !== orgId) throw notFound(sm('repositoryDoesNotExist'));
    return repo;
  };
  const primaryRepo = async (orgId: string, projectId: string) => {
    const project = await orgProject(orgId, projectId);
    const primary = (await ctx.identity.listProjectRepos(project.id)).find((r) => r.primary);
    if (!primary) throw badRequest(sm('projectNoRepositoryAddOneSettings'));
    return orgRepo(orgId, primary.id);
  };
  const setRepoEnabled = async (req: Parameters<typeof auth.org>[0], repo: Awaited<ReturnType<typeof orgRepo>>) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = parseRequest(z.object({ enabled: z.boolean() }), req.body);
    if (body.enabled && !k.code.config.enabled) throw badRequest(k.code.config.reason || sm('codeIndexingOffServer'));
    await k.code.setEnabled(repo, body.enabled, user.id);
    await ctx.audit({
      orgId: org.id,
      actor: { kind: 'user', id: user.id },
      action: 'knowledge.code.settings',
      target: repo.id,
      data: { enabled: body.enabled, projectId: repo.projectId, repo: repo.slug },
    });
    return { repo: (await k.code.repoInfo(repo.id))! };
  };
  const syncRepo = async (repo: Awaited<ReturnType<typeof orgRepo>>) => {
    const row = await k.code.loadRow(repo.id);
    if (!row?.enabled) throw badRequest(sm('codeIndexingNotTurnedRepository'));
    k.code.requestSync(repo.id);
    return { repo: (await k.code.repoInfo(repo.id))! };
  };

  return { orgRepo, primaryRepo, setRepoEnabled, syncRepo };
}
