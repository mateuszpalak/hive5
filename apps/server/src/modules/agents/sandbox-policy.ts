import type { Id } from '@hive/contracts';
import type { CoreIsolationOptions } from '@hive/hive5-core-client';
import type { ToolDefinition } from '@hive/plugin-sdk';
import type { ModuleEnvKey } from '../../sdk.ts';

export const HIVE_MCP_SERVER = 'hive';

export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

export function readOnlyToolNames(tools: Pick<ToolDefinition, 'name' | 'readOnly'>[], server = HIVE_MCP_SERVER): string[] {
  return tools.filter((t) => t.readOnly === true).map((t) => mcpToolName(server, t.name));
}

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
  requireRunAs: boolean;
  sandbox: 'none' | 'bwrap' | 'seatbelt' | 'auto';
}

export function coreIsolationConfig(env: Partial<Record<ModuleEnvKey, string>>): CoreIsolationConfig {
  const sandbox = (env['HIVE5_CORE_SANDBOX'] ?? 'auto').toLowerCase();
  return {
    requireRunAs: ['1', 'true', 'yes'].includes((env['HIVE5_CORE_REQUIRE_ISOLATION'] ?? '').toLowerCase()),
    sandbox: sandbox === 'none' || sandbox === 'bwrap' || sandbox === 'seatbelt' ? sandbox : 'auto',
  };
}

export function coreIsolation(userId: Id, config: CoreIsolationConfig, writablePaths: string[] = [], network: CoreIsolationOptions['network'] = true): CoreIsolationOptions {
  return {
    runAsKey: `user:${userId}`,
    sandbox: config.sandbox,
    ...(config.requireRunAs ? { required: true } : {}),
    ...(writablePaths.length ? { writablePaths } : {}),
    network,
    limits: { openFiles: 4096 },
  };
}
