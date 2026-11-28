import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  normalizeSidebarGroups,
  setSidebarOrgDefaultBodySchema,
  SIDEBAR_GROUP_SCOPES,
  updateSidebarLayoutBodySchema,
  type Id,
  type IsoDate,
  type SidebarGroup,
  type SidebarGroupScope,
  type SidebarLayout,
} from '@hive/contracts';
import type { AuthApi } from './auth/guards.ts';
import type { EventBus } from './bus.ts';
import type { Db } from './db.ts';
import { writeAudit } from './audit.ts';

/**
 * Idea U8 — channel categories and agent groups in the section sidebar (see
 * `packages/contracts/src/sidebar-groups.ts` for the scope rules).
 *
 *   GET   /api/sidebar-layouts/:scope               the effective layout of the signed-in person
 *   PATCH /api/sidebar-layouts/:scope               { groups?, collapsed? } own layout
 *   PUT   /api/sidebar-layouts/:scope/org-default   { groups | null } org default (admin)
 *
 * Every change is sent as `sidebar.layout.changed` (own → the person's devices, default → the org).
 */

interface Row {
  userId: Id | null;
  groups: SidebarGroup[] | null;
  collapsed: string[];
  updatedAt: Date;
}

const scopeParam = z.object({ scope: z.enum(SIDEBAR_GROUP_SCOPES) });

export async function loadSidebarLayout(db: Db, orgId: Id, userId: Id, scope: SidebarGroupScope): Promise<SidebarLayout> {
  const rows = await db<Row[]>`
    SELECT user_id, groups, collapsed, updated_at FROM sidebar_layouts
    WHERE org_id = ${orgId} AND scope = ${scope} AND (user_id = ${userId} OR user_id IS NULL)`;
  const own = rows.find((r) => r.userId === userId);
  const def = rows.find((r) => r.userId === null);
  const orgDefault = def?.groups ? { groups: def.groups, updatedAt: new Date(def.updatedAt).toISOString() as IsoDate } : null;
  const source = own?.groups ? 'personal' : orgDefault ? 'org' : 'none';
  return {
    scope,
    groups: own?.groups ?? orgDefault?.groups ?? [],
    collapsed: own?.collapsed ?? [],
    source,
    orgDefault,
  };
}

export async function registerSidebarLayoutRoutes(app: FastifyInstance, deps: { db: Db; auth: AuthApi; bus: EventBus }): Promise<void> {
  const { db, auth, bus } = deps;

  app.get('/api/sidebar-layouts/:scope', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<{ layout: SidebarLayout }> => {
    const { scope } = scopeParam.parse(req.params);
    return { layout: await loadSidebarLayout(db, auth.org(req).id, auth.user(req).id, scope) };
  });

  app.patch('/api/sidebar-layouts/:scope', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<{ layout: SidebarLayout }> => {
    const { scope } = scopeParam.parse(req.params);
    const body = updateSidebarLayoutBodySchema.parse(req.body);
    const org = auth.org(req);
    const user = auth.user(req);
    const groups = body.groups === undefined ? undefined : body.groups === null ? null : normalizeSidebarGroups(body.groups);
    const collapsed = body.collapsed === undefined ? undefined : [...new Set(body.collapsed)];
    // a missing field keeps what is stored (only the inserted row takes the defaults)
    await db`
      INSERT INTO sidebar_layouts (org_id, user_id, scope, groups, collapsed, updated_by)
      VALUES (${org.id}, ${user.id}, ${scope}, ${groups ? db.json(groups as never) : null}, ${db.json((collapsed ?? []) as never)}, ${user.id})
      ON CONFLICT ON CONSTRAINT sidebar_layouts_owner_key DO UPDATE SET
        groups = ${groups === undefined ? db`sidebar_layouts.groups` : groups === null ? null : db.json(groups as never)},
        collapsed = ${collapsed === undefined ? db`sidebar_layouts.collapsed` : db.json(collapsed as never)},
        updated_by = EXCLUDED.updated_by,
        updated_at = now()`;
    await bus.emit('sidebar.layout.changed', { orgId: org.id, scope, userId: user.id }, { audience: { users: [user.id] } });
    return { layout: await loadSidebarLayout(db, org.id, user.id, scope) };
  });

  app.put('/api/sidebar-layouts/:scope/org-default', { preHandler: auth.requireOrgRole('admin') }, async (req): Promise<{ layout: SidebarLayout }> => {
    const { scope } = scopeParam.parse(req.params);
    const body = setSidebarOrgDefaultBodySchema.parse(req.body);
    const org = auth.org(req);
    const user = auth.user(req);
    if (body.groups === null) {
      await db`DELETE FROM sidebar_layouts WHERE org_id = ${org.id} AND scope = ${scope} AND user_id IS NULL`;
    } else {
      const groups = normalizeSidebarGroups(body.groups);
      await db`
        INSERT INTO sidebar_layouts (org_id, user_id, scope, groups, updated_by)
        VALUES (${org.id}, NULL, ${scope}, ${db.json(groups as never)}, ${user.id})
        ON CONFLICT ON CONSTRAINT sidebar_layouts_owner_key DO UPDATE SET groups = EXCLUDED.groups, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    }
    await writeAudit(db, {
      orgId: org.id,
      actor: { kind: 'user', id: user.id },
      action: 'org.sidebar.default',
      target: scope,
      data: { groups: body.groups?.length ?? null },
      ip: req.ip,
    });
    await bus.emit('sidebar.layout.changed', { orgId: org.id, scope, userId: null }, { audience: { org: org.id } });
    return { layout: await loadSidebarLayout(db, org.id, user.id, scope) };
  });
}
