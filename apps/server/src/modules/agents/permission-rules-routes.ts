import { z } from 'zod';
import { roleAtLeast } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import { notFound, sm, routeParams, parseRequest, requirePersonInApp } from '../../sdk.ts';
import { listRulesQuerySchema, type PermissionRules } from './permission-rules.ts';
import { listStopRulesQuerySchema, stopRuleBodySchema, type StopRules } from './stop-rules.ts';
import * as repo from './repo.ts';

const idValue = z.string().uuid('Invalid identifier');

export function registerPermissionRuleRoutes(ctx: ModuleContext, rules: PermissionRules): void {
  const { app, auth, db } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const signedIn = { preHandler: auth.requireUser };
  const access = createRunAccess(ctx);

  app.get('/approvals/:approvalId/rule-options', signedIn, async (req) => {
    const { approvalId } = routeParams(req, z.object({ approvalId: idValue }));
    const user = auth.user(req);
    const approval = await repo.getApproval(db, approvalId);
    if (!approval) throw notFound(sm('approvalRequestNotFound'));
    const role = await auth.getOrgRole(user.id, approval.orgId);
    if (!role) throw notFound(sm('approvalRequestNotFound'));
    const options = await rules.options(approval, { userId: user.id, isAdmin: roleAtLeast(role, 'admin') });
    const run = options.eligible ? await repo.getRun(db, approval.runId) : null;
    if (options.eligible && !(run && (await access.canRead(user.id, run, role))))
      return { options: { eligible: false, reason: 'A rule shows the content of the request, which only the participants of the run can see.' } };
    return { options };
  });

  app.get('/permission-rules', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const filter = parseRequest(listRulesQuerySchema, req.query);
    return { rules: await rules.list(org.id, { userId: user.id, isAdmin: roleAtLeast(org.role, 'admin') }, filter) };
  });

  app.delete('/permission-rules/:ruleId', member, async (req) => {
    const { ruleId } = routeParams(req, z.object({ ruleId: idValue }));
    const org = auth.org(req);
    const user = auth.user(req);
    return { rule: await rules.revoke(ruleId, org.id, { userId: user.id, isAdmin: roleAtLeast(org.role, 'admin') }) };
  });
}

export function registerStopRuleRoutes(ctx: ModuleContext, stopRules: StopRules): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };

  app.get('/stop-rules', member, async (req) => {
    const org = auth.org(req);
    return stopRules.list(org.id, roleAtLeast(org.role, 'admin'), parseRequest(listStopRulesQuerySchema, req.query));
  });

  app.post('/stop-rules', admin, async (req) => {
    const org = auth.org(req);
    return { rule: await stopRules.create(org.id, auth.user(req).id, parseRequest(stopRuleBodySchema, req.body)) };
  });

  app.delete('/stop-rules/:ruleId', admin, async (req) => {
    requirePersonInApp(auth.user(req), sm('autonomyPersonInAppOnly'));
    const { ruleId } = routeParams(req, z.object({ ruleId: idValue }));
    const org = auth.org(req);
    return { rule: await stopRules.revoke(org.id, auth.user(req).id, ruleId) };
  });
}
