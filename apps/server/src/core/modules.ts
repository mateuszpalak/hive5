import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import type { HiveConfig } from './config.ts';
import type { Db } from './db.ts';
import type { EventBus } from './bus.ts';
import type { ServiceRegistry } from './services.ts';
import type { AuthApi } from './auth/guards.ts';
import type { PluginRegistry } from './plugins.ts';
import type { PresenceApi } from './ws.ts';
import type { Logger } from './logger.ts';
import type { AuditFn } from './audit.ts';
import type { Identity } from './identity.ts';

/** Everything a backend module gets in `register(ctx)`. */
export interface ModuleContext {
  /** module directory name, e.g. "chat" */
  name: string;
  /** Fastify instance scoped to the prefix /api/<name>; register your routes here */
  app: FastifyInstance;
  /** root Fastify instance, only for routes that must live outside /api/<name> (e.g. /mcp, /webhooks/<app>) */
  rootApp: FastifyInstance;
  db: Db;
  bus: EventBus;
  services: ServiceRegistry;
  auth: AuthApi;
  presence: PresenceApi;
  /** users / orgs / projects lookups */
  identity: Identity;
  config: HiveConfig;
  plugins: PluginRegistry;
  log: Logger;
  /** writable per-module dir: <HIVE_DATA_DIR>/<name> (created) */
  dataDir: string;
  audit: AuditFn;
  /** run after all modules have registered (start schedulers, workers, warm caches) */
  onReady(fn: () => void | Promise<void>): void;
  /** run on shutdown (stop schedulers, abort runs); called in reverse registration order */
  onClose(fn: () => void | Promise<void>): void;
}

export interface HiveModule {
  register(ctx: ModuleContext): void | Promise<void>;
}

export type ModuleContextBase = Omit<ModuleContext, 'name' | 'app' | 'log' | 'dataDir' | 'onReady' | 'onClose'>;

export interface LoadedModules {
  names: string[];
  ready(): Promise<void>;
  close(): Promise<void>;
}

/** Discover `<modulesDir>/<name>/index.ts` exporting `register(ctx)` and register each under /api/<name>. */
export async function loadModules(opts: {
  modulesDir: string;
  base: ModuleContextBase;
  log: Logger;
  only?: string[];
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

  for (const name of dirs) {
    const mod = (await import(pathToFileURL(join(opts.modulesDir, name, 'index.ts')).href)) as Partial<HiveModule>;
    if (typeof mod.register !== 'function') {
      opts.log.warn({ module: name }, 'module index.ts does not export register(ctx); skipped');
      continue;
    }
    const dataDir = join(opts.base.config.dataDir, name);
    await mkdir(dataDir, { recursive: true });
    const log = opts.log.child({ module: name });
    await opts.base.rootApp.register(
      async (scoped) => {
        const ctx: ModuleContext = {
          ...opts.base,
          name,
          app: scoped,
          log,
          dataDir,
          onReady: (fn) => readyHooks.push({ name, fn }),
          onClose: (fn) => closeHooks.push({ name, fn }),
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
