import { z } from 'zod';
import {
  readinessTaskBodySchema,
  roleAtLeast,
  type Id,
  type ProjectReadinessResponse,
  type ProjectRepo,
  type ReadinessCheck,
  type ReadinessTaskResponse,
  type RepoReadiness,
  type RepoReadinessResponse,
} from '@hive/contracts';
import { conflict, createKeyedLock, notFound, parseRequest, renderServerMessage, routeParams, serverLocaleOf, sm, type ModuleContext } from '../../sdk.ts';
import { checkRepo } from './check.ts';
import { ReadinessRepo } from './repo.ts';

const projectParams = z.object({ projectId: z.string().uuid() });
const repoParams = z.object({ repoId: z.string().uuid() });
const CHECKS_PER_MINUTE = { rateLimit: { max: 30, timeWindow: '1 minute' } };

const taskKey = (repoId: Id, check: ReadinessCheck): string => `readiness:${repoId}:${check}`;

export function registerReadinessRoutes(ctx: ModuleContext): void {
  const { app, auth, identity } = ctx;
  const reports = new ReadinessRepo(ctx);
  const perRepo = createKeyedLock();
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin'), config: CHECKS_PER_MINUTE };

  async function openTasks(orgId: Id, repoId: Id, checks: ReadinessCheck[]): Promise<RepoReadiness['openTasks']> {
    const tasks = ctx.services.optional('tasks');
    if (!tasks) return [];
    const found = await Promise.all(checks.map(async (check) => ({ check, task: await tasks.findTaskByDedupeKey(orgId, taskKey(repoId, check), { openOnly: true }) })));
    return found.flatMap(({ check, task }) => (task ? [{ check, taskId: task.id }] : []));
  }

  async function readinessOf(orgId: Id, repos: ProjectRepo[]): Promise<RepoReadiness[]> {
    const byRepo = await reports.lastTwo(
      orgId,
      repos.map((r) => r.id),
    );
    return Promise.all(
      repos.map(async ({ id: repoId }) => {
        const [report = null, previous = null] = byRepo.get(repoId) ?? [];
        const problems = report?.items.filter((i) => i.state === 'problem').map((i) => i.check) ?? [];
        return { repoId, report, previous, openTasks: await openTasks(orgId, repoId, problems) };
      }),
    );
  }

  async function activeRepo(orgId: Id, params: unknown): Promise<ProjectRepo> {
    const { repoId } = routeParams({ params }, repoParams);
    const repo = (await identity.listOrgRepos(orgId)).find((r) => r.id === repoId);
    if (!repo) throw notFound(sm('repositoryDoesNotExist'));
    return repo;
  }

  app.get('/projects/:projectId', member, async (req): Promise<ProjectReadinessResponse> => {
    const org = auth.org(req);
    const { projectId } = routeParams(req, projectParams);
    const project = await identity.getProject(projectId);
    if (!project || project.orgId !== org.id) throw notFound(sm('projectDoesNotExist'));
    return { repos: await readinessOf(org.id, await identity.listProjectRepos(projectId)), canCheck: roleAtLeast(org.role, 'admin') && !project.archivedAt };
  });

  app.post('/repos/:repoId/check', admin, async (req): Promise<RepoReadinessResponse> => {
    const org = auth.org(req);
    const user = auth.user(req);
    const repo = await activeRepo(org.id, req.params);
    await perRepo.run(repo.id, async () => reports.add(org.id, repo.id, user.id, await checkRepo(ctx, repo)));
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'readiness.checked', target: repo.id, data: { projectId: repo.projectId } });
    const [readiness] = await readinessOf(org.id, [repo]);
    return { readiness: readiness! };
  });

  app.post('/repos/:repoId/tasks', member, async (req): Promise<ReadinessTaskResponse> => {
    const org = auth.org(req);
    const user = auth.user(req);
    const repo = await activeRepo(org.id, req.params);
    const { check } = parseRequest(readinessTaskBodySchema, req.body);
    const [latest] = (await reports.lastTwo(org.id, [repo.id])).get(repo.id) ?? [];
    if (!latest?.items.some((i) => i.check === check && i.state === 'problem')) throw conflict(sm('readinessNothingToFix'));
    const locale = serverLocaleOf(await identity.getSettings(user.id));
    const { task, reused } = await ctx.services.tasks.createTaskDeduped(
      {
        orgId: org.id,
        projectId: repo.projectId,
        repoId: repo.id,
        title: renderServerMessage(locale, sm(`readiness.${check}.title`, { repo: repo.name })),
        description: renderServerMessage(locale, sm(`readiness.${check}.description`)),
        dedupeKey: taskKey(repo.id, check),
      },
      { kind: 'user', id: user.id },
    );
    return { taskId: task.id, reused };
  });
}
