import { z } from 'zod';
import { parseCiCheckRef, type Id, type ProjectRepo } from '@hive/contracts';
import { badRequest, forbidden, notFound, routeParams, sm, parseRequest, requirePersonInApp } from '../../../sdk.ts';
import { cleanRuleSet, gateRuleSetSchema } from '../gate-rules.ts';
import * as store from '../store.ts';
import { isAdmin, uuid, type WorkflowRoutes } from './context.ts';

const rulesBody = z.object({ rules: gateRuleSetSchema });
const projectParams = z.object({ projectId: uuid });

export function registerGateRuleRoutes(rt: WorkflowRoutes): void {
  const { ctx, member } = rt;
  const { app, auth } = ctx;

  app.get('/gate-rules', member, async (req) => {
    const org = auth.org(req);
    const rows = await store.listGateRules(ctx.db, org.id);
    return {
      org: rows.find((r) => r.projectId === null) ?? null,
      projects: rows.filter((r) => r.projectId !== null),
      canEdit: isAdmin(org.role),
    };
  });

  app.put('/gate-rules/org', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    requirePersonInApp(user, sm('autonomyPersonInAppOnly'));
    if (!isAdmin(org.role)) throw forbidden(sm('onlyAdminChangeGateRulesOrganization'));
    const { rules } = parseRequest(rulesBody, req.body);
    const clean = cleanRuleSet(rules);
    await assertMembers(org.id, clean.requiredUserIds ?? []);
    await assertCheckRepos(clean.requiredChecks ?? [], await ctx.identity.listOrgRepos(org.id));
    const row = await store.putGateRules(ctx.db, { orgId: org.id, projectId: null, rules: clean, userId: user.id });
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'workflow.gate_rules.updated', target: org.id, data: { level: 'org', rules: clean as never } });
    return { rules: row };
  });

  app.put('/gate-rules/projects/:projectId', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    requirePersonInApp(user, sm('autonomyPersonInAppOnly'));
    if (!isAdmin(org.role)) throw forbidden(sm('onlyAdminChangeGateRulesProject'));
    const { projectId } = routeParams(req, projectParams);
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== org.id) throw notFound(sm('projectNotFound'));
    const { rules } = parseRequest(rulesBody, req.body);
    const clean = cleanRuleSet(rules);
    await assertMembers(org.id, clean.requiredUserIds ?? []);
    await assertCheckRepos(clean.requiredChecks ?? [], await ctx.identity.listProjectRepos(projectId));
    const row = await store.putGateRules(ctx.db, { orgId: org.id, projectId, rules: clean, userId: user.id });
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'workflow.gate_rules.updated', target: projectId, data: { level: 'project', rules: clean as never } });
    return { rules: row };
  });

  app.delete('/gate-rules/projects/:projectId', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    requirePersonInApp(user, sm('autonomyPersonInAppOnly'));
    if (!isAdmin(org.role)) throw forbidden(sm('onlyAdminChangeGateRulesProject'));
    const { projectId } = routeParams(req, projectParams);
    await store.deleteGateRules(ctx.db, org.id, projectId);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'workflow.gate_rules.deleted', target: projectId });
    reply.code(204);
  });

  async function assertCheckRepos(checks: string[], repos: ProjectRepo[]) {
    const known = new Set(repos.flatMap((r) => [r.slug.toLowerCase(), ...(r.githubRepo ? [r.githubRepo.toLowerCase()] : [])]));
    const unknown = checks.map(parseCiCheckRef).filter((c) => c.repo && !known.has(c.repo.toLowerCase()));
    if (unknown.length) throw badRequest(sm('unknownCiRepository', { checks: unknown.map((c) => `${c.name}@${c.repo}`).join(', ') }));
  }

  async function assertMembers(orgId: Id, ids: Id[]) {
    if (!ids.length) return;
    const members = new Set((await ctx.identity.listMembers(orgId)).map((m) => m.userId));
    if (ids.some((id) => !members.has(id))) throw badRequest(sm('requiredPeopleMustMembersOrganization'));
  }
}
