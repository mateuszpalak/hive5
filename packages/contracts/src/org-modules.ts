import { z } from 'zod';
import type { Id } from './domain.ts';

/**
 * PLQ-636 (D86): server modules and their per-org switch.
 *
 * Every server module declares a manifest next to `register(ctx)` (`export const manifest`). A
 * module is either core (always on) or optional; an org admin or owner switches optional modules
 * on and off for the org (`PUT /api/orgs/:orgId/modules/:id`). Default: every module is on. A
 * module that is off keeps its data and its migrations still run; its `/api/<id>` routes answer
 * 404 `module_off` for that org.
 *
 *   GET /api/modules                       the modules of the current org and their state
 *   PUT /api/orgs/:orgId/modules/:id       { enabled } (admin or owner, audited)
 */

/** a module id is its directory name under `apps/server/src/modules` */
export const MODULE_ID_RE = /^[a-z][a-z0-9-]{1,48}$/;
export const moduleIdSchema = z.string().regex(MODULE_ID_RE, 'module id: lowercase letters, digits and hyphens');

export const moduleManifestSchema = z.strictObject({
  /** equals the module directory name */
  id: moduleIdSchema,
  /** false: core, always on; true: an org admin or owner may switch it off */
  optional: z.boolean(),
  /**
   * hard dependencies: modules that must be on while this one is on. Turning off a module that an
   * enabled module requires is refused; turning on a module whose requirement is off is refused.
   * Soft dependencies (`services.optional(...)`, actions that hide) are not listed here.
   */
  requires: z.array(moduleIdSchema).max(50).default([]),
});
export type ModuleManifest = z.infer<typeof moduleManifestSchema>;
/** what a module writes in its `index.ts` (`requires` may be left out) */
export type ModuleManifestInput = z.input<typeof moduleManifestSchema>;

export const moduleStateSchema = z.object({
  id: moduleIdSchema,
  optional: z.boolean(),
  requires: z.array(moduleIdSchema).max(50),
  /** on for this org (core modules are always on) */
  enabled: z.boolean(),
});
export type ModuleState = z.infer<typeof moduleStateSchema>;

/** GET /api/modules and the answer of PUT /api/orgs/:orgId/modules/:id */
export const modulesResponseSchema = z.object({ modules: z.array(moduleStateSchema).max(200) });
export type ModulesResponse = z.infer<typeof modulesResponseSchema>;

/** PUT /api/orgs/:orgId/modules/:id */
export const updateOrgModuleBodySchema = z.strictObject({ enabled: z.boolean() });
export type UpdateOrgModuleBody = z.infer<typeof updateOrgModuleBodySchema>;

/**
 * `details` of a 409 `module_dependency`: turning a module off is refused while `dependents` (enabled
 * modules that require it) are on; turning it on is refused while `missing` (its requirements) are off.
 */
export interface ModuleDependencyDetails {
  module: string;
  dependents?: string[];
  missing?: string[];
}

/** WS `hello`: the modules that are off, per org of the connection (absent org = all on) */
export const modulesOffSchema = z.array(z.object({ orgId: z.string().min(1).max(200), ids: z.array(z.string().max(64)).max(200) })).max(1000);
export type ModulesOff = z.infer<typeof modulesOffSchema>;

/** Server-side check used by core and modules (`ctx.services.modules`). Always present. */
export interface ModulesService {
  /** manifests of the loaded modules */
  manifests(): ModuleManifest[];
  /** true for a core module and for an optional module that is on in the org; false for an unknown id */
  isEnabled(orgId: Id, moduleId: string): Promise<boolean>;
  /** every loaded module with its state in the org */
  list(orgId: Id): Promise<ModuleState[]>;
  /** ids of the modules that are off in the org */
  offIds(orgId: Id): Promise<string[]>;
  /**
   * Switch an optional module; audited and announced (`modules.changed`). Throws 404 for an unknown
   * id, 409 `conflict` for a core module and 409 `module_dependency` for a dependency refusal.
   */
  setEnabled(orgId: Id, moduleId: string, enabled: boolean, actor: { userId: Id; ip?: string | null }): Promise<ModuleState[]>;
}
