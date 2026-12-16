import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { ProviderError } from '@hive/plugin-sdk';

export const AUTH_OVERRIDE_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_IDENTITY_TOKEN',
  'ANTHROPIC_IDENTITY_TOKEN_FILE',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_GATEWAY',
  'CLAUDE_CODE_HOST_CREDS_FILE',
  'CLAUDE_CODE_HOST_AUTH_ENV_VAR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'CLAUDE_CODE_CUSTOM_OAUTH_URL',
  'USE_STAGING_OAUTH',
  'USE_LOCAL_OAUTH',
] as const;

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

const FORBIDDEN_EXTRA = new Set(['DATABASE_URL', 'TEST_DATABASE_URL', 'SESSION_SECRET', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_ID', 'HIVE_SECRETS_FILE', 'HIVE_SECRET_KEY', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_OPTIONS']);

const allowed = (k: string) => ENV_ALLOWLIST.has(k) || k.startsWith('LC_');

export function claudeEnv(configDir: string, extra: Record<string, string> = {}, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || !allowed(k)) continue;
    env[k] = v;
  }
  env['CLAUDE_CONFIG_DIR'] = configDir;
  env['DISABLE_AUTOUPDATER'] = '1';
  env['CLAUDE_AGENT_SDK_CLIENT_APP'] = 'hive/0.1.0';
  for (const [k, v] of Object.entries(extra)) {
    if (AUTH_OVERRIDE_ENV.includes(k as (typeof AUTH_OVERRIDE_ENV)[number]) || FORBIDDEN_EXTRA.has(k) || k.startsWith('DYLD_')) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    env[k] = v;
  }
  return env;
}

function findOnPath(name: string, pathValue = process.env['PATH'] ?? ''): string | null {
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function bundledBinary(): string | null {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
    const bin = join(dirname(pkg), process.platform === 'win32' ? 'claude.exe' : 'claude');
    return existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
}

export function resolveClaudeBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env['HIVE_CLAUDE_BIN'];
  if (explicit) return existsSync(explicit) ? explicit : null;
  return findOnPath('claude', env['PATH']) ?? (existsSync(join(homedir(), '.local/bin/claude')) ? join(homedir(), '.local/bin/claude') : null) ?? bundledBinary();
}

export class ClaudeCliMissingError extends ProviderError {
  override name = 'ClaudeCliMissingError';
  constructor() {
    super('cli_missing', 'The "claude" program (Claude Code CLI) was not found on the server. Install it or set HIVE_CLAUDE_BIN.');
  }
}

export function requireClaudeBinary(env?: NodeJS.ProcessEnv): string {
  const bin = resolveClaudeBinary(env);
  if (!bin) throw new ClaudeCliMissingError();
  return bin;
}

export function stripTerminalCodes(value: string): string {
  let out = '';
  let i = 0;
  while (i < value.length) {
    const c = value.charCodeAt(i);
    if (c === 0x1b && value[i + 1] === ']') {
      i += 2;
      while (i < value.length && value.charCodeAt(i) !== 0x07 && value.charCodeAt(i) !== 0x1b) i += 1;
      i += value.charCodeAt(i) === 0x1b ? 2 : 1;
      out += ' ';
      continue;
    }
    if (c === 0x1b && value[i + 1] === '[') {
      i += 2;
      while (i < value.length && !/[A-Za-z~]/.test(value[i] ?? '')) i += 1;
      i += 1;
      continue;
    }
    if (c === 0x1b) {
      i += 2;
      continue;
    }
    out += value[i] === '\r' ? '\n' : (value[i] ?? '');
    i += 1;
  }
  return out;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
