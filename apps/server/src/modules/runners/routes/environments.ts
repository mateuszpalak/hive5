import { z } from 'zod';
import { repoEnvironmentCommandsSchema, repoEnvironmentConsentBodySchema, type Id, type RepoEnvironmentResponse, type RepoEnvironmentsResponse, type RunEnvironmentResponse } from '@hive/contracts';
import { conflict, notFound, parseRequest, requirePersonInApp, routeParams, sm } from '../../../sdk.ts';
import { runEnvironment } from '../environments.ts';
import type { RunnersRuntime } from '../runtime.ts';

const repoParams = z.object({ repoId: z.string().uuid() });
const runParams = z.object({ runId: z.string().uuid() });

export function registerEnvironmentRoutes(rt: RunnersRuntime): void {
  const { ctx, member, environments } = rt;
  const admin = { preHandler: ctx.auth.requireOrgRole('admin') };

  const repoOf = async (orgId: Id, params: unknown): Promise<Id> => {
    const { repoId } = routeParams({ params }, repoParams);
    if (!(await ctx.identity.listOrgRepos(orgId)).some((r) => r.id === repoId)) throw notFound();
    return repoId;
  };

  ctx.app.get('/environments', member, async (req): Promise<RepoEnvironmentsResponse> => {
    return { environments: await environments.list(ctx.auth.org(req).id, ctx.auth.user(req).id) };
  });

  ctx.app.put('/repos/:repoId/environment', admin, async (req): Promise<RepoEnvironmentResponse> => {
    const org = ctx.auth.org(req);
    const user = requirePersonInApp(ctx.auth.user(req), sm('environmentPersonOnly'));
    const repoId = await repoOf(org.id, req.params);
    const commands = parseRequest(repoEnvironmentCommandsSchema, req.body);
    await environments.save(org.id, repoId, user.id, commands);
    const environment = await environments.forUser(org.id, repoId, user.id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.environment.updated', target: repoId, data: { ...commands } });
    return { environment };
  });

  ctx.app.delete('/repos/:repoId/environment', admin, async (req): Promise<RepoEnvironmentResponse> => {
    const org = ctx.auth.org(req);
    const user = requirePersonInApp(ctx.auth.user(req), sm('environmentPersonOnly'));
    const repoId = await repoOf(org.id, req.params);
    if (await environments.remove(org.id, repoId)) {
      await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.environment.removed', target: repoId, data: {} });
    }
    return { environment: null };
  });

  ctx.app.put('/repos/:repoId/environment/consent', member, async (req): Promise<RepoEnvironmentResponse> => {
    const org = ctx.auth.org(req);
    const user = requirePersonInApp(ctx.auth.user(req), sm('environmentPersonOnly'));
    const repoId = await repoOf(org.id, req.params);
    const { fingerprint } = parseRequest(repoEnvironmentConsentBodySchema, req.body);
    if (!(await environments.allow(org.id, repoId, user.id, fingerprint))) throw conflict(sm('environmentChanged'));
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.environment.allowed', target: repoId, data: { fingerprint } });
    return { environment: await environments.forUser(org.id, repoId, user.id) };
  });

  ctx.app.delete('/repos/:repoId/environment/consent', member, async (req): Promise<RepoEnvironmentResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const repoId = await repoOf(org.id, req.params);
    await environments.withdraw(org.id, repoId, user.id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.environment.withdrawn', target: repoId, data: {} });
    return { environment: await environments.forUser(org.id, repoId, user.id) };
  });

  ctx.app.get('/runs/:runId/environment', member, async (req): Promise<RunEnvironmentResponse> => {
    const { runId } = routeParams(req, runParams);
    if (!(await ctx.services.agents.canReadRun(ctx.auth.user(req).id, runId))) throw notFound();
    return { environment: await runEnvironment(rt, runId) };
  });
}
