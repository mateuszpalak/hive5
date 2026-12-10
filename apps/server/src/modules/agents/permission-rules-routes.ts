import { z } from 'zod';
import { roleAtLeast, type Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { notFound, sm } from '../../sdk.ts';
import { listRulesQuerySchema, type PermissionRules } from './permission-rules.ts';
import { listStopRulesQuerySchema, stopRuleBodySchema, type StopRules } from './stop-rules.ts';
import * as repo from './repo.ts';

const idParam = (key: string) => z.object({ [key]: z.string().uuid('Invalid identifier') });

export function registerPermissionRuleRoutes(ctx: ModuleContext, rules: PermissionRules): void {
  const { app, auth, db } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const signedIn = { preHandler: auth.requireUser };

  app.get('/approvals/:approvalId/rule-options', signedIn, async (req) => {
    const { approvalId } = idParam('approvalId').parse(req.params) as { approvalId: Id };
    const user = auth.user(req);
    const approval = await repo.getApproval(db, approvalId);
    if (!approval) throw notFound(sm('approvalRequestNotFound'));
    const role = await auth.getOrgRole(user.id, approval.orgId);
    if (!role) throw notFound(sm('approvalRequestNotFound'));
    return { options: await rules.options(approval, { userId: user.id, isAdmin: roleAtLeast(role, 'admin') }) };
  });

  app.get('/permission-rules', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const filter = listRulesQuerySchema.parse(req.query);
    return { rules: await rules.list(org.id, { userId: user.id, isAdmin: roleAtLeast(org.role, 'admin') }, filter) };
  });

  app.delete('/permission-rules/:ruleId', member, async (req) => {
    const { ruleId } = idParam('ruleId').parse(req.params) as { ruleId: Id };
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
    return stopRules.list(org.id, roleAtLeast(org.role, 'admin'), listStopRulesQuerySchema.parse(req.query));
  });

  app.post('/stop-rules', admin, async (req) => {
    const org = auth.org(req);
    return { rule: await stopRules.create(org.id, auth.user(req).id, stopRuleBodySchema.parse(req.body)) };
  });

  app.delete('/stop-rules/:ruleId', admin, async (req) => {
    const { ruleId } = idParam('ruleId').parse(req.params) as { ruleId: Id };
    const org = auth.org(req);
    return { rule: await stopRules.revoke(org.id, auth.user(req).id, ruleId) };
  });
}
