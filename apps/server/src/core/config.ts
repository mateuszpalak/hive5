import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { SETUP_TOKEN_PREFIX, type SupportContact } from '@hive/contracts';

/** Repository root (apps/server/src/core → ../../../..). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const SERVER_SRC = resolve(REPO_ROOT, 'apps/server/src');

const bool = z.union([z.boolean(), z.string()]).transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const csv = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

/** HIVE_AGENT_RUNTIME: core = always hive5-core, sdk = in-process Agent SDK, auto = core when the socket answers. */
export type AgentRuntimeMode = 'core' | 'sdk' | 'auto';

/** on unless the variable is exactly '0' */
const offWhenZero = z
  .string()
  .optional()
  .transform((v) => v !== '0');
/** a positive number of ms, else null (= the module default) */
const positiveMs = z
  .string()
  .optional()
  .transform((v) => {
    const n = Number(v ?? '');
    return Number.isFinite(n) && n > 0 ? n : null;
  });
/** at least 1000 ms, else null (= the module default) */
const msAtLeast1000 = z
  .string()
  .optional()
  .transform((v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 1000 ? n : null;
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3560),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** full connection URL; empty = assembled from HIVE_DATABASE_HOST + POSTGRES_* (docker) or the dev default */
  DATABASE_URL: z.string().default(''),
  /** `host:port` of Postgres; with it the URL is assembled from POSTGRES_USER/PASSWORD/DB (the password from HIVE_SECRETS_FILE) */
  HIVE_DATABASE_HOST: z.string().default(''),
  POSTGRES_USER: z.string().default('hive'),
  POSTGRES_PASSWORD: z.string().default(''),
  POSTGRES_DB: z.string().default('hive'),
  /** public URL of the server (OAuth redirect, links in notifications, the run MCP URL of devices); unset = http://localhost:<PORT> */
  HIVE_BASE_URL: z.string().url().optional(),
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  HIVE_ALLOWED_EMAILS: csv,
  HIVE_ALLOWED_DOMAINS: csv,
  SESSION_SECRET: z.string().default(''),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  HIVE_DATA_DIR: z.string().default('data'),
  HIVE_WEB_DIST: z.string().default('apps/web/dist'),
  HIVE_PLUGINS_DIR: z.string().default('plugins'),
  HIVE_CATALOG_DIR: z.string().default('catalog'),
  /** extra allowed CORS origins (comma separated); Tauri origins are always allowed */
  HIVE_CORS_ORIGINS: csv,
  ALLOW_DEV_LOGIN: bool.default(false),
  /**
   * PLQ-523 (D50): one-time token that lets the first person create the admin account
   * (`POST /api/setup/admin`) while the server has no users. Empty = the server generates one and
   * logs it once at startup. Stops working once the first admin exists.
   */
  HIVE_SETUP_TOKEN: z
    .string()
    .trim()
    .default('')
    .refine(
      (v) => v === '' || (v.startsWith(SETUP_TOKEN_PREFIX) && v.length >= SETUP_TOKEN_PREFIX.length + 22 && v.length <= 200),
      `expected ${SETUP_TOKEN_PREFIX} followed by at least 22 characters`,
    ),
  /** name of the org created for the first user */
  HIVE_ORG_NAME: z.string().default('Hive5'),
  /**
   * dotenv-format file with secrets (SESSION_SECRET, GOOGLE_CLIENT_SECRET, DATABASE_URL …). Values
   * from it are used when the variable is empty in the environment, so secrets never have to be in
   * the process environment (readable through /proc/<pid>/environ by anything with the same uid).
   */
  HIVE_SECRETS_FILE: z.string().default(''),
  /**
   * proxy hops whose X-Forwarded-For is trusted (comma separated IPs/CIDRs, or a hop count).
   * Default: loopback only (tailscale serve / Vite proxy on the same host).
   */
  HIVE_TRUST_PROXY: z.string().default('loopback'),
  /**
   * Tauri updater manifest (latest.json, e.g. from GitHub Releases) served to desktop apps by
   * GET /api/desktop/updates/…; empty = only <HIVE_DATA_DIR>/desktop/latest.json (if present).
   */
  HIVE_DESKTOP_UPDATE_MANIFEST_URL: z.string().default(''),
  /**
   * PLQ-436: manifest of the preview channel ("Update channel: preview"); empty = `latest-preview.json`
   * next to HIVE_DESKTOP_UPDATE_MANIFEST_URL (and <HIVE_DATA_DIR>/desktop/latest-preview.json).
   */
  HIVE_DESKTOP_UPDATE_PREVIEW_MANIFEST_URL: z.string().default(''),
  /** PLQ-466: where people get help (http/https), shown on the "Support" page; empty = no link */
  HIVE_SUPPORT_URL: z
    .string()
    .trim()
    .default('')
    .refine((v) => v === '' || (/^https?:\/\//i.test(v) && URL.canParse(v) && v.length <= 500), 'expected an http(s):// address'),
  /** PLQ-466: support e-mail shown on the "Support" page; empty = no e-mail */
  HIVE_SUPPORT_EMAIL: z
    .string()
    .trim()
    .default('')
    .refine((v) => v === '' || z.email().max(254).safeParse(v).success, 'expected an e-mail address'),

  // PLQ-530: module settings. Modules read them from `ctx.config.modules`, never from process.env,
  // so `createTestApp({ env })` reaches them. Invalid values fall back to the default (no startup error).
  /** agents: core = always hive5-core, sdk = in-process Agent SDK, anything else = auto */
  HIVE_AGENT_RUNTIME: z
    .string()
    .optional()
    .transform((v): AgentRuntimeMode => {
      const t = (v ?? '').trim().toLowerCase();
      return t === 'core' || t === 'sdk' ? t : 'auto';
    }),
  /**
   * PLQ-571 (D60 h2, transitional): '1' = the server may still make model calls itself (the
   * router judge, the workflow draft, the review judge) on the logins stored on the server when
   * the payer has no online device. Off by default; PLQ-575 finishes the transitional server mode.
   */
  HIVE_LEGACY_SERVER_RUNTIME: z
    .string()
    .optional()
    .transform((v) => v?.trim() === '1'),
  /** agents: '0' = never pause a run at 95 % of the payer's limit */
  HIVE_LIMIT_PAUSE: offWhenZero,
  /** agents: '0' = no "Resume after reset" sweeper */
  HIVE_LIMIT_PAUSE_SWEEP: offWhenZero,
  /** agents: sweeper interval in ms (>= 100; otherwise the module default, 30 s) */
  HIVE_LIMIT_PAUSE_SWEEP_MS: z
    .string()
    .optional()
    .transform((v) => (Number(v) >= 100 ? Number(v) : null)),
  /** automations: '0' = no schedule catch-up, watchdog and polls */
  HIVE_AUTOMATIONS_BACKGROUND: offWhenZero,
  /** team: '0' = no periodic sweep */
  HIVE_TEAM_BACKGROUND: offWhenZero,
  /** dashboard: '0' = no inbox state pruning */
  HIVE_DASHBOARD_BACKGROUND: offWhenZero,
  /** tasks: '0' = no Linear sync scheduler */
  HIVE_TASKS_LINEAR_SCHEDULER: offWhenZero,
  /** workflows: CI gate re-check interval in ms (default 60 s, minimum 5 s; 0 or invalid = off) */
  HIVE_WORKFLOW_GATE_POLL_MS: z
    .string()
    .optional()
    .transform((v) => {
      const n = v === undefined ? 60_000 : Number(v);
      return Number.isFinite(n) && n > 0 ? Math.max(n, 5_000) : 0;
    }),
  /** runners: resume grace of a disconnected device in ms (> 0; otherwise the module default) */
  HIVE_RUNNER_RESUME_GRACE_MS: positiveMs,
  /** runners: lease of a live herdr view in ms (> 0; otherwise the module default) */
  HIVE_RUNNER_LIVE_LEASE_MS: positiveMs,
  /** PLQ-546: how often open Orca handoffs are checked for their result (default 30 s) */
  HIVE_ORCA_HANDOFF_POLL_MS: positiveMs,
  /** chat: batching window in ms (0 = off, max 30 s); unset = the module default (off in tests) */
  HIVE_CHAT_BATCH_MS: z
    .string()
    .optional()
    .transform((v) => {
      const n = v === undefined || v === '' ? NaN : Number(v);
      return Number.isFinite(n) ? Math.max(0, Math.min(n, 30_000)) : null;
    }),
  /** chat: reminder tick in ms (>= 1000; otherwise the module default) */
  HIVE_CHAT_REMINDER_TICK_MS: msAtLeast1000,
  /** chat: temporary channel TTL sweep in ms (>= 1000; otherwise the module default) */
  HIVE_CHAT_TTL_SWEEP_MS: msAtLeast1000,
  /** a2a: private hosts the SSRF guard lets through (comma separated; throwaway test servers only) */
  HIVE_A2A_ALLOWED_PRIVATE_HOSTS: csv,
});

/**
 * PLQ-530: settings parsed by a module-owned parser (files limits, code index, semantic search,
 * hive5-core connection and isolation). loadConfig copies exactly these keys into
 * `HiveConfig.moduleEnv`; the module passes that record to its parser. Never add a secret here.
 */
export const MODULE_ENV_KEYS = [
  // files (modules/files/config.ts)
  'HIVE_ATTACHMENT_MAX_BYTES',
  'HIVE_ATTACHMENT_URL_TTL_S',
  // knowledge: code index (modules/knowledge/code/config.ts)
  'HIVE_CODE_INDEX',
  'HIVE_CODE_INDEX_MAX_FILE_KB',
  'HIVE_CODE_INDEX_MAX_FILES',
  'HIVE_CODE_INDEX_MAX_TOTAL_MB',
  'HIVE_CODE_INDEX_INTERVAL_MIN',
  // knowledge: semantic search (modules/knowledge/semantic/config.ts)
  'HIVE_EMBEDDINGS',
  'HIVE_EMBEDDING_MODEL',
  'HIVE_EMBEDDING_DTYPE',
  'HIVE_EMBEDDINGS_OFFLINE',
  'HIVE_EMBEDDING_MIN_SIMILARITY',
  'HIVE_EMBEDDING_THREADS',
  'HIVE_EMBEDDING_CACHE_DIR',
  // agents: hive5-core (modules/agents/core-bridge.ts, sandbox-policy.ts, run-mcp.ts)
  'HIVE5_CORE_SOCKET',
  'HIVE5_CORE_STATE_DIR',
  'HIVE5_CORE_MCP_URL',
  'HIVE5_CORE_SANDBOX',
  'HIVE5_CORE_REQUIRE_ISOLATION',
  // runners: SHA-256 (hex) of the host runner's secret written by server.sh (modules/runners/host-runner.ts,
  // PLQ-590); a hash, not the secret, which never leaves the host
  'HIVE_HOST_RUNNER_SECRET_HASH',
] as const;

export type ModuleEnvKey = (typeof MODULE_ENV_KEYS)[number];

/** Variables that may come from HIVE_SECRETS_FILE (and are removed from process.env after loading). */
export const SECRET_ENV_KEYS = [
  'SESSION_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'DATABASE_URL',
  'POSTGRES_PASSWORD',
  'GOOGLE_CLIENT_ID',
  'HIVE_ALLOWED_EMAILS',
  'HIVE_ALLOWED_DOMAINS',
  'HIVE_ORG_NAME',
  'HIVE_SETUP_TOKEN',
] as const;

/** development fallback only; production refuses it (docker/rotate-postgres-password.sh) */
const DEV_DATABASE_URL = 'postgres://hive:hive@127.0.0.1:5442/hive';

export interface HiveConfig {
  env: 'development' | 'production' | 'test';
  isProd: boolean;
  host: string;
  port: number;
  logLevel: string;
  databaseUrl: string;
  baseUrl: string;
  google: { clientId: string; clientSecret: string; enabled: boolean };
  allowedEmails: string[];
  allowedDomains: string[];
  sessionSecret: string;
  sessionTtlDays: number;
  dataDir: string;
  webDist: string;
  pluginsDir: string;
  catalogDir: string;
  corsOrigins: string[];
  allowDevLogin: boolean;
  orgName: string;
  /** PLQ-523: HIVE_SETUP_TOKEN ('' = generate one at startup while the server has no users) */
  setupToken: string;
  /** cookies get the Secure flag when the base URL is https */
  secureCookies: boolean;
  /** absolute path of HIVE_SECRETS_FILE ('' when unused); agents are never allowed to read it */
  secretsFile: string;
  /** Fastify trustProxy value */
  trustProxy: boolean | string | number;
  desktopUpdateManifestUrl: string;
  desktopUpdatePreviewManifestUrl: string;
  /** PLQ-466: public support contact (GET /api/health); fields absent when unset */
  support: SupportContact;
  /** PLQ-530: module settings (HIVE_* variables), parsed here so tests can set them through loadConfig */
  modules: ModuleSettings;
  /** PLQ-530: raw values of MODULE_ENV_KEYS (only the ones set), for module-owned parsers */
  moduleEnv: Readonly<Partial<Record<ModuleEnvKey, string>>>;
}

export interface ModuleSettings {
  agentRuntime: AgentRuntimeMode;
  /** PLQ-571 (D60 h2): transitional server mode; false = model calls only on the payer's devices */
  legacyServerRuntime: boolean;
  limitPause: boolean;
  limitPauseSweep: boolean;
  /** null = module default */
  limitPauseSweepMs: number | null;
  automationsBackground: boolean;
  teamBackground: boolean;
  dashboardBackground: boolean;
  tasksLinearScheduler: boolean;
  /** 0 = off */
  workflowGatePollMs: number;
  runnerResumeGraceMs: number | null;
  runnerLiveLeaseMs: number | null;
  /** null = module default (30 s) */
  orcaHandoffPollMs: number | null;
  /** null = module default (off in tests) */
  chatBatchMs: number | null;
  chatReminderTickMs: number | null;
  chatTtlSweepMs: number | null;
  a2aAllowedPrivateHosts: string[];
}

const absolute = (p: string) => (isAbsolute(p) ? p : resolve(REPO_ROOT, p));

/** Load `<repo>/.env` (if present) into process.env without overriding existing vars. */
export function loadDotEnv(path = resolve(REPO_ROOT, '.env')): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

/** Merge values from HIVE_SECRETS_FILE into an env copy (only for keys that are empty/unset). */
export function withSecretsFile(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const file = env['HIVE_SECRETS_FILE'];
  if (!file) return env;
  const path = absolute(file);
  let parsed: Record<string, string>;
  try {
    parsed = parseEnv(readFileSync(path, 'utf8')) as Record<string, string>;
  } catch (err) {
    // eslint-disable-next-line preserve-caught-error -- the cause may quote the secrets file; the message keeps only its reason
    throw new Error(`Cannot read HIVE_SECRETS_FILE (${path}): ${err instanceof Error ? err.message : String(err)}`);
  }
  const out: NodeJS.ProcessEnv = { ...env };
  for (const key of SECRET_ENV_KEYS) {
    // with HIVE_DATABASE_HOST the URL is assembled (the file's DATABASE_URL points at the host port)
    if (key === 'DATABASE_URL' && out['HIVE_DATABASE_HOST']) continue;
    if (!out[key] && parsed[key]) out[key] = parsed[key];
  }
  return out;
}

/** Remove secrets from process.env once the config holds them, so child processes never inherit them. */
export function scrubSecretsFromEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const key of ['SESSION_SECRET', 'GOOGLE_CLIENT_SECRET', 'DATABASE_URL', 'TEST_DATABASE_URL', 'POSTGRES_PASSWORD', 'HIVE_SETUP_TOKEN']) delete env[key];
}

/** The connection URL: DATABASE_URL, or one assembled from HIVE_DATABASE_HOST + POSTGRES_*; production never accepts the default password. */
export function resolveDatabaseUrl(e: { NODE_ENV: string; DATABASE_URL: string; HIVE_DATABASE_HOST: string; POSTGRES_USER: string; POSTGRES_PASSWORD: string; POSTGRES_DB: string }): string {
  const prod = e.NODE_ENV === 'production';
  let url = e.DATABASE_URL.trim();
  if (!url && e.HIVE_DATABASE_HOST.trim()) {
    if (!e.POSTGRES_PASSWORD) throw new Error('POSTGRES_PASSWORD is required (HIVE_DATABASE_HOST without a password); run docker/rotate-postgres-password.sh');
    url = `postgres://${encodeURIComponent(e.POSTGRES_USER)}:${encodeURIComponent(e.POSTGRES_PASSWORD)}@${e.HIVE_DATABASE_HOST.trim()}/${encodeURIComponent(e.POSTGRES_DB)}`;
  }
  if (!url) {
    if (prod) throw new Error('DATABASE_URL (or HIVE_DATABASE_HOST + POSTGRES_PASSWORD) is required in production');
    return DEV_DATABASE_URL;
  }
  if (prod) {
    let password = '';
    try {
      password = decodeURIComponent(new URL(url).password);
    } catch {
      throw new Error('DATABASE_URL is invalid');
    }
    if (!password || password === 'hive' || password.length < 16) {
      throw new Error('The database password is the default one or too short; in production run docker/rotate-postgres-password.sh');
    }
  }
  return url;
}

function parseTrustProxy(v: string): boolean | string | number {
  const t = v.trim().toLowerCase();
  if (t === 'true') return true;
  if (t === 'false' || t === '') return false;
  if (/^\d+$/.test(t)) return Number(t);
  return v.trim();
}

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): HiveConfig {
  const env = withSecretsFile(rawEnv);
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration (.env): ${issues}`);
  }
  const e = parsed.data;
  let sessionSecret = e.SESSION_SECRET;
  if (!sessionSecret) {
    if (e.NODE_ENV === 'production') throw new Error('SESSION_SECRET is required in production');
    sessionSecret = 'dev-insecure-session-secret-change-me';
  }
  if (e.NODE_ENV === 'production' && sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must have at least 32 characters');
  }
  const baseUrl = (e.HIVE_BASE_URL ?? `http://localhost:${e.PORT}`).replace(/\/+$/, '');
  return {
    env: e.NODE_ENV,
    isProd: e.NODE_ENV === 'production',
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    databaseUrl: resolveDatabaseUrl(e),
    baseUrl,
    google: {
      clientId: e.GOOGLE_CLIENT_ID,
      clientSecret: e.GOOGLE_CLIENT_SECRET,
      enabled: Boolean(e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET),
    },
    allowedEmails: e.HIVE_ALLOWED_EMAILS,
    allowedDomains: e.HIVE_ALLOWED_DOMAINS.map((d) => d.replace(/^@/, '')),
    sessionSecret,
    sessionTtlDays: e.SESSION_TTL_DAYS,
    dataDir: absolute(e.HIVE_DATA_DIR),
    webDist: absolute(e.HIVE_WEB_DIST),
    pluginsDir: absolute(e.HIVE_PLUGINS_DIR),
    catalogDir: absolute(e.HIVE_CATALOG_DIR),
    corsOrigins: e.HIVE_CORS_ORIGINS,
    allowDevLogin: e.ALLOW_DEV_LOGIN,
    orgName: e.HIVE_ORG_NAME,
    setupToken: e.HIVE_SETUP_TOKEN,
    secureCookies: baseUrl.startsWith('https://'),
    secretsFile: e.HIVE_SECRETS_FILE ? absolute(e.HIVE_SECRETS_FILE) : '',
    trustProxy: parseTrustProxy(e.HIVE_TRUST_PROXY),
    desktopUpdateManifestUrl: e.HIVE_DESKTOP_UPDATE_MANIFEST_URL.trim(),
    desktopUpdatePreviewManifestUrl: e.HIVE_DESKTOP_UPDATE_PREVIEW_MANIFEST_URL.trim(),
    support: { ...(e.HIVE_SUPPORT_URL ? { url: e.HIVE_SUPPORT_URL } : {}), ...(e.HIVE_SUPPORT_EMAIL ? { email: e.HIVE_SUPPORT_EMAIL } : {}) },
    modules: {
      agentRuntime: e.HIVE_AGENT_RUNTIME,
      legacyServerRuntime: e.HIVE_LEGACY_SERVER_RUNTIME,
      limitPause: e.HIVE_LIMIT_PAUSE,
      limitPauseSweep: e.HIVE_LIMIT_PAUSE_SWEEP,
      limitPauseSweepMs: e.HIVE_LIMIT_PAUSE_SWEEP_MS,
      automationsBackground: e.HIVE_AUTOMATIONS_BACKGROUND,
      teamBackground: e.HIVE_TEAM_BACKGROUND,
      dashboardBackground: e.HIVE_DASHBOARD_BACKGROUND,
      tasksLinearScheduler: e.HIVE_TASKS_LINEAR_SCHEDULER,
      workflowGatePollMs: e.HIVE_WORKFLOW_GATE_POLL_MS,
      runnerResumeGraceMs: e.HIVE_RUNNER_RESUME_GRACE_MS,
      runnerLiveLeaseMs: e.HIVE_RUNNER_LIVE_LEASE_MS,
      orcaHandoffPollMs: e.HIVE_ORCA_HANDOFF_POLL_MS,
      chatBatchMs: e.HIVE_CHAT_BATCH_MS,
      chatReminderTickMs: e.HIVE_CHAT_REMINDER_TICK_MS,
      chatTtlSweepMs: e.HIVE_CHAT_TTL_SWEEP_MS,
      a2aAllowedPrivateHosts: e.HIVE_A2A_ALLOWED_PRIVATE_HOSTS,
    },
    moduleEnv: Object.fromEntries(MODULE_ENV_KEYS.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]]]))),
  };
}

/** Email allowlist check. Empty allowlists = nobody may sign in with Google (explicit opt-in). */
export function isEmailAllowed(config: Pick<HiveConfig, 'allowedEmails' | 'allowedDomains'>, email: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (config.allowedEmails.includes(normalized)) return true;
  const domain = normalized.split('@')[1];
  return domain !== undefined && config.allowedDomains.includes(domain);
}
