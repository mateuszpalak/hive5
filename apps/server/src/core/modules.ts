import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { moduleManifestSchema, type ModuleManifest, type ModuleManifestInput } from '@hive/contracts';
import type { HiveConfig } from './config.ts';
import { parseModuleSettings } from './settings.ts';
import type { Db } from './db.ts';
import type { EventBus } from './bus.ts';
import type { ServiceRegistry } from './services.ts';
import type { AuthApi } from './auth/guards.ts';
import type { PluginRegistry } from './plugins.ts';
import type { PresenceApi } from './ws.ts';
import type { Logger } from './logger.ts';
import type { AuditFn } from './audit.ts';
import type { Identity } from './identity.ts';
import type { HostGate } from './host-gate.ts';
import { moduleGuard, type ModulesServiceImpl } from './org-modules.ts';
import type { ProjectDeleteHandler, ProjectDeletion } from './project-deletion.ts';

export type ModuleConfig = Omit<HiveConfig, 'moduleEnv'>;

export interface ModuleContext<S = unknown> {
  name: string;
  settings: S;
  app: FastifyInstance;
  rootApp: FastifyInstance;
  db: Db;
  bus: EventBus;
  services: ServiceRegistry;
  auth: AuthApi;
  presence: PresenceApi;
  identity: Identity;
  config: ModuleConfig;
  plugins: PluginRegistry;
  log: Logger;
  dataDir: string;
  audit: AuditFn;
  appFetch: typeof fetch;
  hostGate: Pick<HostGate, 'claim'>;
  onReady(fn: () => void | Promise<void>): void;
  onClose(fn: () => void | Promise<void>): void;
  onProjectDelete(fn: ProjectDeleteHandler): void;
}

export interface HiveModule {
  register(ctx: ModuleContext): void | Promise<void>;
  manifest?: ModuleManifestInput;
}

export type ModuleContextBase = Omit<ModuleContext, 'name' | 'settings' | 'config' | 'app' | 'log' | 'dataDir' | 'onReady' | 'onClose' | 'onProjectDelete'> & { config: HiveConfig };

export interface LoadedModules {
  names: string[];
  ready(): Promise<void>;
  close(): Promise<void>;
}

export async function loadModules(opts: {
  modulesDir: string;
  base: ModuleContextBase;
  log: Logger;
  only?: string[];
  modules?: ModulesServiceImpl;
  projectDeletion?: ProjectDeletion;
}): Promise<LoadedModules> {
  const readyHooks: { name: string; fn: () => void | Promise<void> }[] = [];
  const closeHooks: { name: string; fn: () => void | Promise<void> }[] = [];
  const names: string[] = [];
  if (!existsSync(opts.modulesDir)) return { names, ready: async () => {}, close: async () => {} };

  const dirs = (await readdir(opts.modulesDir, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && existsSync(join(opts.modulesDir, d.name, 'index.ts')))
    .map((d) => d.name)
    .filter((n) => !opts.only || opts.only.includes(n))
    .sort();

  const loaded: { name: string; mod: Partial<HiveModule>; manifest: ModuleManifest; settings: unknown }[] = [];
  for (const name of dirs) {
    const mod = (await import(pathToFileURL(join(opts.modulesDir, name, 'index.ts')).href)) as Partial<HiveModule>;
    if (typeof mod.register !== 'function') {
      opts.log.warn({ module: name }, 'module index.ts does not export register(ctx); skipped');
      continue;
    }
    const manifest = readManifest(name, mod.manifest);
    loaded.push({ name, mod, manifest, settings: parseModuleSettings(name, manifest.settings, opts.base.config.moduleEnv) });
  }
  const loadedIds = new Set(loaded.map((l) => l.name));
  for (const { manifest } of loaded) {
    const unknown = manifest.requires.filter((id) => !loadedIds.has(id));
    if (unknown.length) opts.log.warn({ module: manifest.id, requires: unknown }, 'module requires modules that are not loaded');
  }
  opts.modules?.setManifests(loaded.map((l) => l.manifest));

  for (const { name, mod, manifest, settings } of loaded) {
    const dataDir = join(opts.base.config.dataDir, name);
    await mkdir(dataDir, { recursive: true });
    const log = opts.log.child({ module: name });
    await opts.base.rootApp.register(
      async (scoped) => {
        if (manifest.optional && opts.modules) scoped.addHook('onRequest', moduleGuard(name, { identity: opts.base.identity, modules: opts.modules }));
        const ctx: ModuleContext = {
          ...opts.base,
          name,
          settings,
          app: scoped,
          log,
          dataDir,
          onReady: (fn) => readyHooks.push({ name, fn }),
          onClose: (fn) => closeHooks.push({ name, fn }),
          onProjectDelete: (fn) => opts.projectDeletion?.register(name, fn),
        };
        await mod.register!(ctx);
      },
      { prefix: `/api/${name}` },
    );
    names.push(name);
    log.debug('module registered');
  }

  return {
    names,
    async ready() {
      for (const h of readyHooks) {
        try {
          await h.fn();
        } catch (err) {
          opts.log.error({ err, module: h.name }, 'module onReady failed');
        }
      }
    },
    async close() {
      for (const h of [...closeHooks].reverse()) {
        try {
          await h.fn();
        } catch (err) {
          opts.log.error({ err, module: h.name }, 'module onClose failed');
        }
      }
    },
  };
}

export function readManifest(dirName: string, raw: unknown): ModuleManifest {
  if (raw === undefined) return { id: dirName, optional: false, requires: [] };
  const manifest = moduleManifestSchema.parse(raw);
  if (manifest.id !== dirName) throw new Error(`module "${dirName}": manifest id "${manifest.id}" must equal the directory name`);
  if (manifest.requires.includes(manifest.id)) throw new Error(`module "${dirName}": a module cannot require itself`);
  return manifest;
}
