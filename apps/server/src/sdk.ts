/**
 * Stable import surface for backend modules:
 *
 *   import type { ModuleContext } from '../../sdk.ts';
 *   import { HttpError, notFound } from '../../sdk.ts';
 *
 * Modules should import core things only from here (not from core/* directly).
 */
export type { ModuleContext, HiveModule } from './core/modules.ts';
export type { Db, Tx, Queryable } from './core/db.ts';
export type { EventBus, EmitOptions, EventMeta, AudienceResolver, TopicAuthorizer } from './core/bus.ts';
export type { ServiceRegistry } from './core/services.ts';
export type { AuthApi, AuthUser, OrgContext } from './core/auth/guards.ts';
export type { PresenceApi } from './core/ws.ts';
export type { PluginRegistry, LoadedPlugin, PluginVersionInfo } from './core/plugins.ts';
export type { AgentRuntimeMode, HiveConfig, ModuleEnvKey, ModuleSettings } from './core/config.ts';
export type { Logger } from './core/logger.ts';
export type { AuditInput } from './core/audit.ts';
export type { Identity } from './core/identity.ts';
export { HttpError, badRequest, unauthorized, forbidden, notFound, conflict, projectArchived, ServiceUnavailableError } from './core/errors.ts';
// PLQ-631 (D89): what a module removes when an archived project is deleted
export type { ProjectDeleteHandler } from './core/project-deletion.ts';
// PLQ-485 (D42): message keys for API errors, notifications, system messages and seeded content
export { sm, renderServerMessage, renderLocalizable, serverLocaleOf } from '@hive/contracts';
export type { ServerMessage, ServerLocale, Localizable } from '@hive/contracts';
// PLQ-636 (D86): the module manifest exported next to register(ctx)
export type { ModuleManifestInput } from '@hive/contracts';
export { createPluginKv } from './core/plugin-kv.ts';
// PLQ-521: manifest-named files (entry, instructionsFile, canvas.entry) stay inside the item dir
export { resolveItemFile } from './core/item-path.ts';
export type { ItemFileResult } from './core/item-path.ts';
export { slugify } from './core/identity.ts';
export { randomToken, hmac } from './core/auth/tokens.ts';
export { REPO_ROOT } from './core/config.ts';
// PLQ-574 (D60, h2): the transitional server mode as a `resolveRunRunner` input (one place)
export { agentServerMode } from './core/server-mode.ts';
