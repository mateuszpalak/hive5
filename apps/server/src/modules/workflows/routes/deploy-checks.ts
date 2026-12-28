import {
  DEFAULT_DEPLOY_ENVIRONMENT,
  DEFAULT_DEPLOY_WATCH_HOURS,
  deployCheckSettingsBodySchema,
  roleAtLeast,
  type DeployCheck,
  type DeployCheckSettingsView,
  type DeployFixTaskResponse,
  type Id,
  type Project,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { conflict, createKeyedLock, forbidden, notFound, parseRequest, renderServerMessage, requirePersonInApp, routeParams, serverLocaleOf, sm } from '../../../sdk.ts';
import * as deploys from '../deploy/store.ts';
import { deployChecksOf, figureTexts, pullRequestUrl, readFigures } from '../deploy/view.ts';
import { announceDeployCheck } from '../deploy/watch.ts';
import { isRunParticipant } from '../participants.ts';
import * as store from '../store.ts';
import { idParams, runParams, uuid, type WorkflowRoutes } from './context.ts';

const MAX_TASK_RUNS = 10;
const taskParams = z.object({ taskId: uuid });
const projectParams = z.object({ projectId: uuid });

export function registerDeployCheckRoutes(rt: WorkflowRoutes): void {
  const { ctx, member, loadRun } = rt;
  const { app, auth, identity } = ctx;
  const perCheck = createKeyedLock();

  app.get('/runs/:runId/deploy-checks', member, async (req): Promise<{ checks: DeployCheck[] }> => {
    const { runId } = routeParams(req, runParams);
    const { run } = await loadRun(req, runId);
    if (!(await isRunParticipant(ctx, run, auth.user(req).id))) throw forbidden(sm('runPrivateParticipantsOnly'));
    return { checks: await deployChecksOf(ctx, run.orgId, [run.id]) };
  });

  app.get('/tasks/:taskId/deploy-checks', member, async (req): Promise<{ checks: DeployCheck[] }> => {
    const { taskId } = routeParams(req, taskParams);
    const org = auth.org(req);
    const runs = await store.listRunRows(ctx.db, { orgId: org.id, taskId, viewerId: auth.user(req).id, limit: MAX_TASK_RUNS });
    const readable = runs.filter((r) => r.participant).map((r) => r.id);
    return { checks: await deployChecksOf(ctx, org.id, readable) };
  });

  async function openRegression(req: FastifyRequest) {
    const { id } = routeParams(req, idParams);
    const check = await deploys.readableCheck(ctx.db, { id, orgId: auth.org(req).id, userId: auth.user(req).id });
    if (!check) throw notFound(sm('deployCheckNotFound'));
    if (check.state !== 'regression') throw conflict(sm('deployCheckNoRegression'));
    return check;
  }

  async function handle(req: FastifyRequest, check: deploys.CheckRow, taskId: Id | null): Promise<void> {
    const userId = auth.user(req).id;
    const handled = await deploys.handleRegression(ctx.db, check, { userId, taskId });
    if (!handled.includes(check.id)) throw conflict(sm('deployCheckAlreadyHandled'));
    await ctx.audit({
      orgId: check.orgId,
      actor: { kind: 'user', id: userId },
      action: taskId ? 'workflow.deploy_check.fix_task' : 'workflow.deploy_check.dismissed',
      target: check.id,
      data: { repo: check.repo, number: check.number, release: check.releaseVersion, ...(taskId ? { taskId } : {}) },
    });
    for (const id of handled) await announceDeployCheck(ctx, { id, orgId: check.orgId });
  }

  async function createFixTask(req: FastifyRequest, check: deploys.CheckRow): Promise<DeployFixTaskResponse> {
    const user = auth.user(req);
    const locale = serverLocaleOf(await identity.getSettings(user.id));
    const { repo, number, environment, releaseVersion, releaseUrl } = check;
    const pullRequest = pullRequestUrl(check);
    const repoId = (await identity.listProjectRepos(check.projectId)).find((r) => r.githubRepo?.toLowerCase() === repo)?.id ?? null;
    const facts = { pullRequest, release: releaseUrl ?? releaseVersion ?? '', environment, ...figureTexts(locale, readFigures(check.figures)) };
    const { task, reused } = await ctx.services.get('tasks').createTaskDeduped(
      {
        orgId: check.orgId,
        projectId: check.projectId,
        repoId,
        title: renderServerMessage(locale, sm('deployFixTask.title', { repo, number })),
        description: renderServerMessage(locale, sm('deployFixTask.description', facts)),
        links: [
          { kind: 'url', url: pullRequest, title: `${repo}#${number}` },
          ...(releaseUrl ? [{ kind: 'url' as const, url: releaseUrl, title: renderServerMessage(locale, sm('deployFixTask.release')) }] : []),
        ],
        dedupeKey: `deploy-regression:${check.projectId}:${environment}:${releaseVersion}`,
      },
      { kind: 'user', id: user.id },
    );
    return { taskId: task.id, reused };
  }

  app.post('/deploy-checks/:id/fix-task', member, async (req): Promise<DeployFixTaskResponse> => {
    requirePersonInApp(auth.user(req));
    const { id } = routeParams(req, idParams);
    return perCheck.run(id, async () => {
      const check = await openRegression(req);
      if (check.fixTaskId) return { taskId: check.fixTaskId, reused: true };
      if (check.handledAt) throw conflict(sm('deployCheckAlreadyHandled'));
      const created = await createFixTask(req, check);
      await handle(req, check, created.taskId);
      return created;
    });
  });

  app.post('/deploy-checks/:id/dismiss', member, async (req, reply) => {
    requirePersonInApp(auth.user(req));
    const { id } = routeParams(req, idParams);
    await perCheck.run(id, async () => handle(req, await openRegression(req), null));
    reply.code(204);
  });

  async function loadProject(req: FastifyRequest): Promise<Project> {
    const { projectId } = routeParams(req, projectParams);
    const project = await identity.getProject(projectId);
    if (!project || project.orgId !== auth.org(req).id) throw notFound(sm('projectNotFound'));
    return project;
  }

  async function settingsView(req: FastifyRequest, project: Project): Promise<DeployCheckSettingsView> {
    const sentry = ctx.services.optional('sentry');
    const [row, repos, sentryConnected] = await Promise.all([deploys.settingsOf(ctx.db, project.id), identity.listProjectRepos(project.id), sentry?.isConnected(project.orgId) ?? false]);
    const named = await Promise.all(repos.map((r) => (r.githubRepo ? sentry?.projectOf(project.orgId, { projectId: project.id, repo: r.githubRepo }) : null)));
    return {
      settings: { on: Boolean(row?.enabledAt), environment: row?.environment ?? DEFAULT_DEPLOY_ENVIRONMENT, hours: row?.watchHours ?? DEFAULT_DEPLOY_WATCH_HOURS },
      sentryConnected,
      sentryProjects: [...new Set(named.flatMap((n) => (n ? [n] : [])))],
      canChange: roleAtLeast(auth.org(req).role, 'admin'),
    };
  }

  app.get('/deploy-checks/projects/:projectId', member, async (req) => settingsView(req, await loadProject(req)));

  app.put('/deploy-checks/projects/:projectId', member, async (req) => {
    if (!roleAtLeast(auth.org(req).role, 'admin')) throw forbidden(sm('deployCheckAdminsOnly'));
    const project = await loadProject(req);
    const settings = parseRequest(deployCheckSettingsBodySchema, req.body);
    const userId = auth.user(req).id;
    await deploys.saveSettings(ctx.db, { orgId: project.orgId, projectId: project.id, userId, settings });
    await ctx.audit({ orgId: project.orgId, actor: { kind: 'user', id: userId }, action: 'workflow.deploy_check.settings', target: project.id, data: { ...settings } });
    return settingsView(req, project);
  });
}
