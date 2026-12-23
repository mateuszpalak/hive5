import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { apiErrorBody } from '@hive/contracts';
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
import { SetupToken } from './core/auth/setup.ts';
import { registerCoreRoutes } from './core/core-routes.ts';
import { OrgInvites } from './core/invites.ts';
import { appFetch, integrationFetch } from './core/app-fetch.ts';
import { WsHub } from './core/ws.ts';
import { PluginRegistry } from './core/plugins.ts';
import { loadModules, type LoadedModules } from './core/modules.ts';
import { ProjectDeletion } from './core/project-deletion.ts';
import { writeAudit } from './core/audit.ts';
import { toApiError } from './core/errors.ts';
import { createFeaturesService, loadPreviewFeatures, registerFeatureRoutes } from './core/features.ts';
import { addSecurityHeaders } from './core/security-headers.ts';
import { registerSidebarLayoutRoutes } from './core/sidebar-layouts.ts';
import { createModulesService, registerModuleRoutes } from './core/org-modules.ts';
import type { PreviewFeatureDescriptor } from '@hive/contracts';

export const VERSION: string = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version;

export const TAURI_ORIGINS = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'];
export const DEV_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173'];
export const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

export interface BuildOptions {
  config: HiveConfig;
  log?: Logger;
  google?: GoogleOAuth | null;
  modules?: string[];
  modulesDir?: string;
  migrate?: boolean;
  previewFeatures?: PreviewFeatureDescriptor[];
  outboundFetch?: typeof fetch;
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

const SERVER_RUNTIME_REMOVED =
  'HIVE_LEGACY_SERVER_RUNTIME no longer has an effect: agents run only on the devices of the person who pays for the run. Remove it from the environment (docs/SELF-HOSTING.md).';
const NON_SPA_PREFIXES = ['/api/', '/auth/', '/ws', '/mcp', '/webhooks/', '/a2a/'];

function startupLog(config: HiveConfig, given: Logger | undefined): Logger {
  const log = given ?? createLogger({ level: config.logLevel, pretty: !config.isProd && process.stdout.isTTY });
  if (config.removedServerRuntimeRequested) log.warn(SERVER_RUNTIME_REMOVED);
  return log;
}

async function serveWebApp(app: FastifyInstance, webDist: string): Promise<void> {
  const hasWeb = existsSync(join(webDist, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/', wildcard: false, index: ['index.html'] });
  }
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    if (hasWeb && req.method === 'GET' && !NON_SPA_PREFIXES.some((p) => path.startsWith(p))) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send(apiErrorBody('not_found', `Not found: ${req.method} ${path}`));
  });
}

function registerBusAccess(bus: EventBus, identity: Identity): void {
  bus.registerAudienceResolver('org', (orgId) => identity.orgMemberIds(orgId));
  bus.registerAudienceResolver('project', async (projectId) => {
    const project = await identity.getProject(projectId);
    return project ? identity.orgMemberIds(project.orgId) : [];
  });
  bus.registerTopicAuthorizer('user', (userId, topic) => topic === `user:${userId}`);
  bus.registerTopicAuthorizer('org', async (userId, topic) => (await identity.getOrgRole(userId, topic.slice(4))) !== null);
}

export async function buildApp(opts: BuildOptions): Promise<HiveApp> {
  const { config } = opts;
  const log = startupLog(config, opts.log);
  const db = createDb(config.databaseUrl);

  if (opts.migrate !== false) {
    const migrations = await collectMigrations({
      coreDir: join(SERVER_SRC, 'core/migrations'),
      modulesDir: opts.modulesDir ?? join(SERVER_SRC, 'modules'),
    });
    const res = await runMigrations(db, migrations, log);
    if (res.applied.length) log.info({ applied: res.applied.length }, 'migrations applied');
  }

  const fastifyLog: FastifyBaseLogger = log;
  const app = Fastify({
    loggerInstance: fastifyLog,
    trustProxy: config.trustProxy as string,
    bodyLimit: 10 * 1024 * 1024,
  });

  const bus = new EventBus(log.child({ component: 'bus' }));
  const services = createServiceRegistry();
  const identity = new Identity(db, config.orgName);
  const sessions = new SessionStore(db, config.sessionSecret, config.sessionTtlDays);
  const auth = createAuthApi(sessions, identity);
  const features = createFeaturesService({ db, identity, descriptors: opts.previewFeatures ?? loadPreviewFeatures(undefined, log) });
  services.provide('features', features);
  const orgModules = createModulesService({ db, bus });
  services.provide('modules', orgModules);
  const hub = new WsHub(bus, identity, log.child({ component: 'ws' }));
  const plugins = new PluginRegistry({ pluginsDir: config.pluginsDir, dataDir: config.dataDir, baseUrl: config.baseUrl, log: log.child({ component: 'plugins' }) });
  await plugins.scan();
  const google = opts.google !== undefined ? opts.google : config.google.enabled ? createGoogleOAuth({ clientId: config.google.clientId, clientSecret: config.google.clientSecret }) : null;

  registerBusAccess(bus, identity);

  addSecurityHeaders(app, { indexHtmlPath: join(config.webDist, 'index.html'), https: config.baseUrl.startsWith('https://') });
  await app.register(cookie, { secret: config.sessionSecret });
  await app.register(cors, {
    credentials: true,
    methods: CORS_METHODS,
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      const allowed =
        TAURI_ORIGINS.includes(origin) || (!config.isProd && DEV_ORIGINS.includes(origin)) || config.corsOrigins.includes(origin.toLowerCase()) || origin === new URL(config.baseUrl).origin;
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
    const { status, body, unexpected } = toApiError(err, { exposeInternal: !config.isProd && !config.reachableByOthers });
    if (unexpected) req.log.error({ err }, 'unhandled error');
    return reply.status(status).send(body);
  });

  const invites = new OrgInvites(db);
  const setupToken = (await identity.hasUsers()) ? SetupToken.none() : SetupToken.forFreshServer(config.setupToken, log);
  await registerAuthRoutes(app, { config, db, sessions, identity, invites, bus, hub, google, setupToken, log, version: VERSION });
  const projectDeletion = new ProjectDeletion(log.child({ component: 'project-deletion' }));
  const { support, repoSources } = config;
  await registerCoreRoutes(app, { db, auth, identity, invites, sessions, bus, hub, version: VERSION, serverUrl: config.baseUrl, support, repoSources, projectDeletion });
  await registerFeatureRoutes(app, { db, auth, identity, bus, service: features });
  await registerSidebarLayoutRoutes(app, { db, auth, bus });
  await registerModuleRoutes(app, { auth, modules: orgModules });
  hub.register(app, (token) => auth.verifyToken(token), { isSessionActive: (id) => sessions.isActive(id), modulesOff: (orgId) => orgModules.offIds(orgId) });
  sessions.onRevoked((sessionId) => hub.closeSession(sessionId));

  const modules = await loadModules({
    modulesDir: opts.modulesDir ?? join(SERVER_SRC, 'modules'),
    log,
    ...(opts.modules ? { only: opts.modules } : {}),
    modules: orgModules,
    projectDeletion,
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
      appFetch: appFetch(opts.outboundFetch ?? integrationFetch(config.repoSources.allowedPrivateHosts)),
      audit: (entry) => writeAudit(db, entry),
    },
  });

  await serveWebApp(app, resolve(config.webDist));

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
