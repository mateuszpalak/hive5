import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * Variables that would make Codex authenticate with something other than the account stored in
 * the user's CODEX_HOME (an API key of the server, another login). Stripped from every child.
 */
export const AUTH_OVERRIDE_ENV = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'AZURE_OPENAI_API_KEY'] as const;

/**
 * The child environment is built from an ALLOWLIST (clean env, docs/HIVE-CORE.md §9.2): the
 * server's own variables (DATABASE_URL, SESSION_SECRET, HIVE_* …) never reach Codex or the
 * commands an agent runs.
 */
export const ENV_ALLOWLIST = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'TZ',
  'TERM',
  'TMPDIR',
  'TMP',
  'TEMP',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'SystemRoot',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'WINDIR',
  'ProgramData',
  'ProgramFiles',
]);

const FORBIDDEN_EXTRA = new Set([
  'DATABASE_URL',
  'TEST_DATABASE_URL',
  'SESSION_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_CLIENT_ID',
  'HIVE_SECRETS_FILE',
  'HIVE_SECRET_KEY',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'NODE_OPTIONS',
  'CODEX_HOME',
]);

const allowed = (k: string) => ENV_ALLOWLIST.has(k) || k.startsWith('LC_');

/**
 * Environment of a `codex` child bound to one Hive5 user: allowlisted variables, the user's own
 * CODEX_HOME (their login and thread history), and `extra` (e.g. GH_TOKEN of the workspace) minus
 * authentication overrides and server secrets.
 */
export function codexEnv(codexHome: string, extra: Record<string, string> = {}, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || !allowed(k)) continue;
    env[k] = v;
  }
  env['CODEX_HOME'] = codexHome;
  for (const [k, v] of Object.entries(extra)) {
    if ((AUTH_OVERRIDE_ENV as readonly string[]).includes(k) || FORBIDDEN_EXTRA.has(k) || k.startsWith('DYLD_')) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    env[k] = v;
  }
  return env;
}

function findOnPath(name: string, pathValue: string): string | null {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** `codex` CLI: $HIVE_CODEX_BIN, then PATH, then the usual install locations. */
export function resolveCodexBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env['HIVE_CODEX_BIN'];
  if (explicit) return existsSync(explicit) ? explicit : null;
  const fromPath = findOnPath('codex', env['PATH'] ?? '');
  if (fromPath) return fromPath;
  for (const p of [join(homedir(), '.local/bin/codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex']) if (existsSync(p)) return p;
  return null;
}

export class CodexCliMissingError extends Error {
  override name = 'CodexCliMissingError';
  constructor() {
    super('Nie znaleziono programu „codex” (Codex CLI) na serwerze. Zainstaluj go (npm i -g @openai/codex) lub ustaw HIVE_CODEX_BIN.');
  }
}

export function requireCodexBinary(env?: NodeJS.ProcessEnv): string {
  const bin = resolveCodexBinary(env);
  if (!bin) throw new CodexCliMissingError();
  return bin;
}

/**
 * `codex app-server` arguments. Hive5 decides the tools, so Codex's own extras that would act
 * outside the approval model are switched off (web search, notifications, hooks of the user's
 * config, plugins/apps, sub-agents, browser/computer use).
 */
export function appServerArgs(): string[] {
  const off = ['hooks', 'plugins', 'apps', 'multi_agent', 'browser_use', 'computer_use', 'image_generation', 'in_app_browser'];
  return [
    'app-server',
    '--listen',
    'stdio://',
    // every Hive5 user has their own CODEX_HOME: the login must live there, not in a shared OS keyring
    '-c',
    'cli_auth_credentials_store="file"',
    '-c',
    'web_search="disabled"',
    '-c',
    'notify=[]',
    ...off.flatMap((f) => ['-c', `features.${f}=false`]),
  ];
}
