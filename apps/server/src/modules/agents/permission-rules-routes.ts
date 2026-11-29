import { z } from 'zod';
import { roleAtLeast, type Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { notFound } from '../../sdk.ts';
import { listRulesQuerySchema, type PermissionRules } from './permission-rules.ts';
import { listStopRulesQuerySchema, stopRuleBodySchema, type StopRules } from './stop-rules.ts';
import * as repo from './repo.ts';

const idParam = (key: string) => z.object({ [key]: z.string().uuid('Niepoprawny identyfikator') });

/**
 * PLQ-428 routes (mounted at /api/agents). Rules are created only through
 * `POST /approvals/:id {decision: 'approve', rule}` (routes.ts) by a signed-in person; there is no
 * route or tool that lets an agent create one.
 *
 * - `GET /approvals/:approvalId/rule-options` — what the card's „Zawsze pozwalaj na…” may offer
 * - `GET /permission-rules?agentId=&projectId=` — „Reguły zgód” (agent page, Settings)
 * - `DELETE /permission-rules/:ruleId` — revoke
 */
export function registerPermissionRuleRoutes(ctx: ModuleContext, rules: PermissionRules): void {
  const { app, auth, db } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const signedIn = { preHandler: auth.requireUser };

  app.get('/approvals/:approvalId/rule-options', signedIn, async (req) => {
    const { approvalId } = idParam('approvalId').parse(req.params) as { approvalId: Id };
    const user = auth.user(req);
    const approval = await repo.getApproval(db, approvalId);
    if (!approval) throw notFound('Nie znaleziono prośby o akceptację');
    const role = await auth.getOrgRole(user.id, approval.orgId);
    if (!role) throw notFound('Nie znaleziono prośby o akceptację');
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

/**
 * PLQ-434 „Reguły zatrzymania” (mounted at /api/agents). Everyone sees the rules (the built-in
 * ones and the organisation's own); only admins add or remove their own. Built-in rules can't be
 * switched off — there is no route for it.
 *
 * - `GET /stop-rules?projectId=` — the list (Settings › Reguły zatrzymania)
 * - `POST /stop-rules` — add (admins)
 * - `DELETE /stop-rules/:ruleId` — remove (admins)
 */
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
