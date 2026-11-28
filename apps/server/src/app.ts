import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { ZodError } from 'zod';
import type { ApiErrorBody } from '@hive/contracts';
import { REPO_ROOT, SERVER_SRC, type HiveConfig } from './core/config.ts';
import { createDb, type Db } from './core/db.ts';
import { createLogger, type Logger } from './core/logger.ts';
import { collectMigrations, runMigrations } from './core/migrate.ts';
import { EventBus } from './core/bus.ts';
import { createServiceRegistry, type ServiceRegistry } from './core/services.ts';
import { Identity } from './core/identity.ts';
import { SessionStore } from './core/auth/sessions.ts';
import { createAuthApi, extractToken, toAuthUser, type AuthApi } from './core/auth/guards.ts';
import { createGoogleOAuth, type GoogleOAuth } from './core/auth/google.ts';
import { registerAuthRoutes } from './core/auth/routes.ts';
import { registerCoreRoutes } from './core/core-routes.ts';
import { WsHub } from './core/ws.ts';
import { PluginRegistry } from './core/plugins.ts';
import { loadModules, type LoadedModules } from './core/modules.ts';
import { writeAudit } from './core/audit.ts';
import { HttpError, ServiceUnavailableError } from './core/errors.ts';
import { createFeaturesService, loadPreviewFeatures, registerFeatureRoutes } from './core/features.ts';
import { registerSidebarLayoutRoutes } from './core/sidebar-layouts.ts';
import type { PreviewFeatureDescriptor } from '@hive/contracts';

export const VERSION: string = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version;

/** Origins of the Tauri webview (desktop & mobile) — always allowed for CORS. */
export const TAURI_ORIGINS = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'];
/** Vite dev server origins (the Tauri window loads them in `desktop:dev`); allowed outside production. */
export const DEV_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173'];
/**
 * Methods allowed cross-origin. @fastify/cors defaults to GET,HEAD,POST, which made every PUT/PATCH/DELETE
 * from the desktop app fail its preflight (the webview reports that as a network error).
 */
export const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

export interface BuildOptions {
  config: HiveConfig;
  log?: Logger;
  /** inject a fake Google client in tests */
  google?: GoogleOAuth | null;
  /** load only these modules (default: all); [] = none */
  modules?: string[];
  modulesDir?: string;
  migrate?: boolean;
  /** preview feature descriptors (default: preview-features.json at the repo root) */
  previewFeatures?: PreviewFeatureDescriptor[];
}

export interface HiveApp {
  app: FastifyInstance;
  db: Db;
  bus: EventBus;
  services: ServiceRegistry;
  auth: AuthApi;
  hub: WsHub;
  plugins: PluginRegistry;
  identity: Identity;
  sessions: SessionStore;
  modules: LoadedModules;
  log: Logger;
  close(): Promise<void>;
}

const NON_SPA_PREFIXES = ['/api/', '/auth/', '/ws', '/mcp', '/webhooks/', '/a2a/'];

export async function buildApp(opts: BuildOptions): Promise<HiveApp> {
  const { config } = opts;
  const log = opts.log ?? createLogger({ level: config.logLevel, pretty: !config.isProd && process.stdout.isTTY });
  const db = createDb(config.databaseUrl);

  if (opts.migrate !== false) {
    const migrations = await collectMigrations({
      coreDir: join(SERVER_SRC, 'core/migrations'),
      modulesDir: opts.modulesDir ?? join(SERVER_SRC, 'modules'),
    });
    const res = await runMigrations(db, migrations, log);
    if (res.applied.length) log.info({ applied: res.applied.length }, 'migrations applied');
  }

  const app = Fastify({
    loggerInstance: log as unknown as FastifyBaseLogger,
    // only the configured hop(s) may set X-Forwarded-For (rate limits and audit IPs rely on req.ip)
    trustProxy: config.trustProxy as string, // boolean | number | 'ip,cidr,…' — all accepted by proxy-addr
    bodyLimit: 10 * 1024 * 1024,
  });

  const bus = new EventBus(log.child({ component: 'bus' }));
  const services = createServiceRegistry();
  const identity = new Identity(db, config.orgName);
  const sessions = new SessionStore(db, config.sessionSecret, config.sessionTtlDays);
  const auth = createAuthApi(sessions, identity);
  const features = createFeaturesService({ db, identity, descriptors: opts.previewFeatures ?? loadPreviewFeatures(undefined, log) });
  services.provide('features', features);
  const hub = new WsHub(bus, identity, log.child({ component: 'ws' }));
  const plugins = new PluginRegistry({ pluginsDir: config.pluginsDir, dataDir: config.dataDir, baseUrl: config.baseUrl, log: log.child({ component: 'plugins' }) });
  await plugins.scan();
  const google =
    opts.google !== undefined ? opts.google : config.google.enabled ? createGoogleOAuth({ clientId: config.google.clientId, clientSecret: config.google.clientSecret }) : null;

  // Core audience resolvers (chat registers "channel").
  bus.registerAudienceResolver('org', (orgId) => identity.orgMemberIds(orgId));
  bus.registerAudienceResolver('project', async (projectId) => {
    const project = await identity.getProject(projectId);
    return project ? identity.orgMemberIds(project.orgId) : [];
  });
  // Users may always subscribe to their own topic: "user:<id>".
  bus.registerTopicAuthorizer('user', (userId, topic) => topic === `user:${userId}`);
  // Org-wide topics: "org:<orgId>".
  bus.registerTopicAuthorizer('org', async (userId, topic) => (await identity.getOrgRole(userId, topic.slice(4))) !== null);

  // ---- plugins ---------------------------------------------------------------------------------
  await app.register(cookie, { secret: config.sessionSecret });
  await app.register(cors, {
    credentials: true,
    methods: CORS_METHODS,
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      const allowed =
        TAURI_ORIGINS.includes(origin) ||
        (!config.isProd && DEV_ORIGINS.includes(origin)) ||
        config.corsOrigins.includes(origin.toLowerCase()) ||
        origin === new URL(config.baseUrl).origin;
      cb(null, allowed);
    },
  });
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  app.decorateRequest('user', null);
  app.decorateRequest('org', null);
  app.addHook('onRequest', async (req) => {
    const token = extractToken(req);
    if (!token) return;
    const verified = await sessions.verify(token);
    if (verified) req.user = toAuthUser(verified);
  });

  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    let status = 500;
    let body: ApiErrorBody;
    if (err instanceof HttpError) {
      status = err.status;
      body = { error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } };
    } else if (err instanceof ZodError) {
      status = 400;
      body = { error: { code: 'validation_error', message: 'Niepoprawne dane', details: err.issues } };
    } else if (err instanceof ServiceUnavailableError) {
      status = 503;
      body = { error: { code: 'service_unavailable', message: err.message } };
    } else if ('statusCode' in err && typeof err.statusCode === 'number' && err.statusCode < 500) {
      status = err.statusCode;
      body = { error: { code: (err as FastifyError).code ?? 'error', message: err.message } };
    } else {
      req.log.error({ err }, 'unhandled error');
      body = { error: { code: 'internal', message: config.isProd ? 'Błąd serwera' : err.message } };
    }
    return reply.status(status).send(body);
  });

  // ---- core routes -----------------------------------------------------------------------------
  await registerAuthRoutes(app, { config, db, sessions, identity, google, log, version: VERSION });
  await registerCoreRoutes(app, { db, auth, identity, sessions, bus, hub, version: VERSION });
  await registerFeatureRoutes(app, { db, auth, identity, bus, service: features });
  await registerSidebarLayoutRoutes(app, { db, auth, bus });
  hub.register(app, (token) => auth.verifyToken(token), { isSessionActive: (id) => sessions.isActive(id) });
  sessions.onRevoked((sessionId) => hub.closeSession(sessionId));

  // ---- modules ---------------------------------------------------------------------------------
  const modules = await loadModules({
    modulesDir: opts.modulesDir ?? join(SERVER_SRC, 'modules'),
    log,
    ...(opts.modules ? { only: opts.modules } : {}),
    base: {
      rootApp: app,
      db,
      bus,
      services,
      auth,
      presence: hub,
      identity,
      config,
      plugins,
      audit: (entry) => writeAudit(db, entry),
    },
  });

  // ---- web (production build) ------------------------------------------------------------------
  const webDist = resolve(config.webDist);
  const hasWeb = existsSync(join(webDist, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/', wildcard: false, index: ['index.html'] });
  }
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    if (hasWeb && req.method === 'GET' && !NON_SPA_PREFIXES.some((p) => path.startsWith(p))) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ error: { code: 'not_found', message: `Nie znaleziono: ${req.method} ${path}` } } satisfies ApiErrorBody);
  });

  await app.ready();
  await modules.ready();

  const cleanup = setInterval(() => void sessions.cleanup().catch((err) => log.warn({ err }, 'session cleanup failed')), 6 * 3600_000);
  cleanup.unref();

  let closed = false;
  return {
    app,
    db,
    bus,
    services,
    auth,
    hub,
    plugins,
    identity,
    sessions,
    modules,
    log,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(cleanup);
      await modules.close();
      hub.close();
      await app.close();
      await plugins.close();
      await bus.idle();
      await db.end({ timeout: 5 });
    },
  };
}
