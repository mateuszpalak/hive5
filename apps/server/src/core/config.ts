import { existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** Repository root (apps/server/src/core → ../../../..). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const SERVER_SRC = resolve(REPO_ROOT, 'apps/server/src');

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const csv = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3560),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().default('postgres://hive:hive@127.0.0.1:5442/hive'),
  /** public URL of the server (OAuth redirect, links in notifications) */
  HIVE_BASE_URL: z.string().url().default('http://localhost:3560'),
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
  /** name of the org created for the first user */
  HIVE_ORG_NAME: z.string().default('Hive'),
});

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
  /** cookies get the Secure flag when the base URL is https */
  secureCookies: boolean;
}

const absolute = (p: string) => (isAbsolute(p) ? p : resolve(REPO_ROOT, p));

/** Load `<repo>/.env` (if present) into process.env without overriding existing vars. */
export function loadDotEnv(path = resolve(REPO_ROOT, '.env')): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HiveConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Niepoprawna konfiguracja (.env): ${issues}`);
  }
  const e = parsed.data;
  let sessionSecret = e.SESSION_SECRET;
  if (!sessionSecret) {
    if (e.NODE_ENV === 'production') throw new Error('SESSION_SECRET jest wymagany w produkcji');
    sessionSecret = 'dev-insecure-session-secret-change-me';
  }
  if (e.NODE_ENV === 'production' && sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET musi mieć co najmniej 32 znaki');
  }
  const baseUrl = e.HIVE_BASE_URL.replace(/\/+$/, '');
  return {
    env: e.NODE_ENV,
    isProd: e.NODE_ENV === 'production',
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    databaseUrl: e.DATABASE_URL,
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
    secureCookies: baseUrl.startsWith('https://'),
  };
}

/** Email allowlist check. Empty allowlists = nobody may sign in with Google (explicit opt-in). */
export function isEmailAllowed(config: Pick<HiveConfig, 'allowedEmails' | 'allowedDomains'>, email: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (config.allowedEmails.includes(normalized)) return true;
  const domain = normalized.split('@')[1];
  return domain !== undefined && config.allowedDomains.includes(domain);
}
