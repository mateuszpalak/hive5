import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SESSION_SECRET_MIN_LENGTH = 32;
export const DEV_SESSION_SECRET_FILE = 'dev-session-secret';

const PUBLIC_DEV_SESSION_SECRET = 'dev-insecure-session-secret-change-me';

export type NodeEnv = 'development' | 'production' | 'test';

export function isLoopbackHost(host: string): boolean {
  const name = host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1');
  return name === 'localhost' || name.endsWith('.localhost') || name === '::1' || /^127(\.\d{1,3}){3}$/.test(name);
}

export function isReachableByOthers(listen: { host: string; baseUrl: string }): boolean {
  return !isLoopbackHost(listen.host) || !isLoopbackHost(new URL(listen.baseUrl).hostname);
}

export function assertDevLoginIsLocal(o: { allowDevLogin: boolean; env: NodeEnv; reachableByOthers: boolean }): void {
  if (!o.allowDevLogin || o.env === 'test') return;
  if (o.env === 'production') throw new Error('ALLOW_DEV_LOGIN=1 lets anyone sign in as anyone and is refused with NODE_ENV=production; set ALLOW_DEV_LOGIN=0');
  if (o.reachableByOthers) {
    throw new Error('ALLOW_DEV_LOGIN=1 lets anyone sign in as anyone and works only on this machine: use a loopback HOST and HIVE_BASE_URL (127.0.0.1, localhost), or set ALLOW_DEV_LOGIN=0');
  }
}

export function resolveSessionSecret(o: { configured: string; env: NodeEnv; reachableByOthers: boolean; dataDir: string }): string {
  if (!o.configured) {
    if (o.env === 'production') throw new Error('SESSION_SECRET is required in production');
    return persistedDevSecret(o.dataDir);
  }
  if (o.configured === PUBLIC_DEV_SESSION_SECRET && (o.env === 'production' || o.reachableByOthers)) {
    throw new Error('SESSION_SECRET is the former built-in development value, which is public; generate one with `openssl rand -base64 48`');
  }
  if (o.env === 'production' && o.configured.length < SESSION_SECRET_MIN_LENGTH) {
    throw new Error(`SESSION_SECRET must have at least ${SESSION_SECRET_MIN_LENGTH} characters`);
  }
  return o.configured;
}

function persistedDevSecret(dataDir: string): string {
  const path = join(dataDir, DEV_SESSION_SECRET_FILE);
  const generated = randomBytes(48).toString('base64url');
  mkdirSync(dataDir, { recursive: true });
  try {
    writeFileSync(path, generated, { flag: 'wx', mode: 0o600 });
    return generated;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  const stored = readFileSync(path, 'utf8').trim();
  if (stored.length < SESSION_SECRET_MIN_LENGTH) throw new Error(`${path} is damaged; delete it to generate a new development secret, or set SESSION_SECRET`);
  return stored;
}
