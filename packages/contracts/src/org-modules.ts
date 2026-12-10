import { z } from 'zod';
import type { Id } from './primitives.ts';

export const MODULE_ID_RE = /^[a-z][a-z0-9-]{1,48}$/;
export const moduleIdSchema = z.string().regex(MODULE_ID_RE, 'module id: lowercase letters, digits and hyphens');

const moduleSettingsSchemaSchema = z.custom<z.ZodType>((v) => v instanceof z.ZodType, 'settings: expected a zod schema');

export const moduleManifestSchema = z.strictObject({
  id: moduleIdSchema,
  optional: z.boolean(),
  requires: z.array(moduleIdSchema).max(50).default([]),
  settings: moduleSettingsSchemaSchema.optional(),
});
export type ModuleManifest = z.infer<typeof moduleManifestSchema>;
export type ModuleManifestInput = z.input<typeof moduleManifestSchema>;

export const moduleStateSchema = z.object({
  id: moduleIdSchema,
  optional: z.boolean(),
  requires: z.array(moduleIdSchema).max(50),
  enabled: z.boolean(),
});
export type ModuleState = z.infer<typeof moduleStateSchema>;

export const modulesResponseSchema = z.object({ modules: z.array(moduleStateSchema).max(200) });
export type ModulesResponse = z.infer<typeof modulesResponseSchema>;

export const updateOrgModuleBodySchema = z.strictObject({ enabled: z.boolean() });
export type UpdateOrgModuleBody = z.infer<typeof updateOrgModuleBodySchema>;

export interface ModuleDependencyDetails {
  module: string;
  dependents?: string[];
  missing?: string[];
}

export const modulesOffSchema = z.array(z.object({ orgId: z.string().min(1).max(200), ids: z.array(z.string().max(64)).max(200) })).max(1000);
export type ModulesOff = z.infer<typeof modulesOffSchema>;

export interface ModulesService {
  manifests(): ModuleManifest[];
  isEnabled(orgId: Id, moduleId: string): Promise<boolean>;
  list(orgId: Id): Promise<ModuleState[]>;
  offIds(orgId: Id): Promise<string[]>;
  setEnabled(orgId: Id, moduleId: string, enabled: boolean, actor: { userId: Id; ip?: string | null }): Promise<ModuleState[]>;
}
