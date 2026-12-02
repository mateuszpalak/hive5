import type { Id } from '@hive/contracts';
import type { CoreIsolationOptions } from '@hive/hive5-core-client';
import type { ToolDefinition } from '@hive/plugin-sdk';
import type { ModuleEnvKey } from '../../sdk.ts';

/**
 * Isolation policy of server agent sessions executed by hive5-core (docs/HIVE5-CORE.md §9):
 * - a dedicated unprivileged uid per Hive5 user (`runAsKey`), allocated by the root daemon;
 * - bubblewrap when available: only the workspace, the user's Claude config and the session dir
 *   are writable;
 * - a clean environment (the daemon starts children with an allowlist; we never pass secrets).
 */

/** MCP server name of the Hive5 tools inside Claude Code (tools appear as mcp__hive__<name>). */
export const HIVE_MCP_SERVER = 'hive';

export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

/** Hive5/app tools that run without asking in `ask_first` (Claude Code allow rules). */
export function readOnlyToolNames(tools: Pick<ToolDefinition, 'name' | 'readOnly'>[], server = HIVE_MCP_SERVER): string[] {
  return tools.filter((t) => t.readOnly === true).map((t) => mcpToolName(server, t.name));
}

/** Environment variables that must never reach an agent session (validated before session.start). */
export const FORBIDDEN_SESSION_ENV = new Set([
  'DATABASE_URL',
  'TEST_DATABASE_URL',
  'POSTGRES_PASSWORD',
  'SESSION_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_CLIENT_ID',
  'HIVE_SECRETS_FILE',
  'HIVE_SECRET_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'NODE_OPTIONS',
]);

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Only explicit, non-secret additions (e.g. HIVE_GIT_TOKEN for git push) reach the session. */
export function sessionEnv(extra: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (!ENV_NAME_RE.test(k) || FORBIDDEN_SESSION_ENV.has(k) || k.startsWith('HIVE5_CORE_') || k.startsWith('DYLD_')) continue;
    if (typeof v !== 'string' || v.length > 32 * 1024) continue;
    out[k] = v;
  }
  return out;
}

export interface CoreIsolationConfig {
  /** require the separate uid (fail instead of running as the daemon user) */
  requireRunAs: boolean;
  /** 'auto' = bwrap when the daemon has it; 'seatbelt' = macOS Seatbelt (HIVE5-CORE.md §9.10) */
  sandbox: 'none' | 'bwrap' | 'seatbelt' | 'auto';
}

/** `env` = ctx.config.moduleEnv (HIVE5_CORE_SANDBOX, HIVE5_CORE_REQUIRE_ISOLATION) */
export function coreIsolationConfig(env: Partial<Record<ModuleEnvKey, string>>): CoreIsolationConfig {
  const sandbox = (env['HIVE5_CORE_SANDBOX'] ?? 'auto').toLowerCase();
  return {
    requireRunAs: ['1', 'true', 'yes'].includes((env['HIVE5_CORE_REQUIRE_ISOLATION'] ?? '').toLowerCase()),
    sandbox: sandbox === 'none' || sandbox === 'bwrap' || sandbox === 'seatbelt' ? sandbox : 'auto',
  };
}

/**
 * Isolation requested for a server session acting for `userId`. `network`: `true` = direct (the
 * default), or the egress proxy with the run's allowlist (PLQ-555, HIVE5-CORE.md §9.7).
 */
export function coreIsolation(userId: Id, config: CoreIsolationConfig, writablePaths: string[] = [], network: CoreIsolationOptions['network'] = true): CoreIsolationOptions {
  return {
    runAsKey: `user:${userId}`,
    sandbox: config.sandbox,
    ...(config.requireRunAs ? { required: true } : {}),
    ...(writablePaths.length ? { writablePaths } : {}),
    network,
    // no RLIMIT_AS (Node/V8 reserves huge virtual memory) and no RLIMIT_NPROC (it counts every
    // process of the uid; with a shared uid it would break the whole account)
    limits: { openFiles: 4096 },
  };
}
