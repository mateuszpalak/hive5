import type { FastifyInstance, FastifyRequest, onRequestAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { moduleIdSchema, updateOrgModuleBodySchema, type Id, type ModuleManifest, type ModulesResponse, type ModulesService, type ModuleState, sm } from '@hive/contracts';
import { resolveRequestOrgId, type AuthApi } from './auth/guards.ts';
import type { EventBus } from './bus.ts';
import type { Db } from './db.ts';
import { conflict, HttpError, notFound } from './errors.ts';
import type { Identity } from './identity.ts';
import { writeAudit } from './audit.ts';

/**
 * PLQ-636 (D86): module manifests and the per-org switch of optional modules.
 *
 *   GET /api/modules                       the loaded modules and their state in the current org
 *   PUT /api/orgs/:orgId/modules/:id       { enabled } (admin or owner, audited)
 *
 * State lives in `org_modules` (migration 036); no row = on. `loadModules` registers the manifests
 * (`setManifests`) and, for optional modules, an `onRequest` guard (`moduleGuard`) that answers 404
 * `module_off` for an org where the module is off.
 */

export interface ModulesServiceImpl extends ModulesService {
  /** called by `loadModules` with the manifests of the loaded modules */
  setManifests(manifests: ModuleManifest[]): void;
}

export function createModulesService({ db, bus }: { db: Db; bus: EventBus }): ModulesServiceImpl {
  let byId = new Map<string, ModuleManifest>();
  // per-org stored rows; invalidated on every write by this process (the server runs as one process)
  const cache = new Map<Id, Promise<Map<string, boolean>>>();

  function stored(orgId: Id): Promise<Map<string, boolean>> {
    let hit = cache.get(orgId);
    if (!hit) {
      hit = db<{ moduleId: string; enabled: boolean }[]>`SELECT module_id, enabled FROM org_modules WHERE org_id = ${orgId}`.then((rows) => new Map(rows.map((r) => [r.moduleId, r.enabled])));
      hit.catch(() => cache.delete(orgId));
      cache.set(orgId, hit);
    }
    return hit;
  }

  const effective = (m: ModuleManifest, rows: Map<string, boolean>) => !m.optional || (rows.get(m.id) ?? true);

  async function list(orgId: Id): Promise<ModuleState[]> {
    const rows = await stored(orgId);
    return [...byId.values()].map((m) => ({ id: m.id, optional: m.optional, requires: [...m.requires], enabled: effective(m, rows) }));
  }

  return {
    setManifests(manifests) {
      byId = new Map([...manifests].sort((a, b) => a.id.localeCompare(b.id)).map((m) => [m.id, m]));
    },
    manifests: () => [...byId.values()],
    async isEnabled(orgId, moduleId) {
      const m = byId.get(moduleId);
      if (!m) return false;
      if (!m.optional) return true;
      return effective(m, await stored(orgId));
    },
    list,
    async offIds(orgId) {
      return (await list(orgId)).filter((s) => !s.enabled).map((s) => s.id);
    },
    async setEnabled(orgId, moduleId, enabled, actor) {
      const m = byId.get(moduleId);
      if (!m) throw notFound(sm('unknownModule'));
      if (!m.optional) throw conflict(sm('moduleNotOptional', { module: moduleId }));
      let changed = false;
      await db.begin(async (tx) => {
        // one switch per org at a time, so two admins cannot pass each other's dependency check
        await tx`SELECT id FROM orgs WHERE id = ${orgId} FOR UPDATE`;
        const rows = new Map((await tx<{ moduleId: string; enabled: boolean }[]>`SELECT module_id, enabled FROM org_modules WHERE org_id = ${orgId}`).map((r) => [r.moduleId, r.enabled]));
        const on = (id: string) => {
          const dep = byId.get(id);
          return dep ? effective(dep, rows) : false;
        };
        if (!enabled) {
          const dependents = [...byId.values()].filter((o) => o.id !== moduleId && o.requires.includes(moduleId) && on(o.id)).map((o) => o.id);
          if (dependents.length) {
            throw new HttpError(409, 'module_dependency', sm('moduleRequiredBy', { module: moduleId, dependents: dependents.join(', ') }), { module: moduleId, dependents });
          }
        } else {
          const missing = m.requires.filter((id) => !on(id));
          if (missing.length) {
            throw new HttpError(409, 'module_dependency', sm('moduleNeedsModules', { module: moduleId, missing: missing.join(', ') }), { module: moduleId, missing });
          }
        }
        changed = effective(m, rows) !== enabled;
        await tx`
          INSERT INTO org_modules (org_id, module_id, enabled, updated_by) VALUES (${orgId}, ${moduleId}, ${enabled}, ${actor.userId})
          ON CONFLICT (org_id, module_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`;
        await writeAudit(tx, { orgId, actor: { kind: 'user', id: actor.userId }, action: 'org.module.toggle', target: moduleId, data: { enabled }, ip: actor.ip ?? null });
      });
      cache.delete(orgId);
      const modules = await list(orgId);
      if (changed) await bus.emit('modules.changed', { orgId, moduleId, enabled, modules }, { audience: { org: orgId } });
      return modules;
    },
  };
}

/**
 * `onRequest` guard of an optional module's scoped routes (`/api/<id>/*`). A signed-in member of
 * the request's org (resolved like `requireOrgRole`) gets 404 `module_off` while the module is off
 * there. Requests without a session or for an org the person is not in pass through to the route's
 * own auth guard, so the guard never tells a stranger which modules an org turned off.
 */
export function moduleGuard(moduleId: string, deps: { identity: Identity; modules: ModulesService }): onRequestAsyncHookHandler {
  return async (req: FastifyRequest) => {
    if (!req.user) return;
    const orgId = await resolveRequestOrgId(req, req.user.id, deps.identity);
    if (!orgId) return;
    if (!(await deps.identity.getOrgRole(req.user.id, orgId))) return;
    if (!(await deps.modules.isEnabled(orgId, moduleId))) throw new HttpError(404, 'module_off', sm('moduleOff', { module: moduleId }), { module: moduleId });
  };
}

export async function registerModuleRoutes(app: FastifyInstance, deps: { auth: AuthApi; modules: ModulesService }): Promise<void> {
  const { auth, modules } = deps;
  const params = z.object({ orgId: z.string().min(1), id: moduleIdSchema });

  app.get('/api/modules', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<ModulesResponse> => ({ modules: await modules.list(auth.org(req).id) }));

  app.put('/api/orgs/:orgId/modules/:id', { preHandler: auth.requireOrgRole('admin') }, async (req): Promise<ModulesResponse> => {
    const { id } = params.parse(req.params);
    const { enabled } = updateOrgModuleBodySchema.parse(req.body);
    const org = auth.org(req);
    return { modules: await modules.setEnabled(org.id, id, enabled, { userId: auth.user(req).id, ip: req.ip }) };
  });
}
