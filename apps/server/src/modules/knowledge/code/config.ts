/**
 * Server-wide limits of the code index (`ctx.config.moduleEnv`, PLQ-530). Projects opt in individually
 * (Knowledge → Code, admins); these bound what one repository may cost.
 *
 * - `HIVE_CODE_INDEX`                 `on` (default) | `off` - server switch
 * - `HIVE_CODE_INDEX_MAX_FILE_KB`     larger files are skipped (default 256)
 * - `HIVE_CODE_INDEX_MAX_FILES`       files per repository (default 5000)
 * - `HIVE_CODE_INDEX_MAX_TOTAL_MB`    indexed text per repository (default 40)
 * - `HIVE_CODE_INDEX_INTERVAL_MIN`    how often enabled repositories are checked for new commits
 *                                     (default 15; 0 = only on demand / merged pull requests)
 */
export interface CodeIndexConfig {
  enabled: boolean;
  /** why it is off ('' when on) */
  reason: string;
  maxFileBytes: number;
  maxFiles: number;
  maxTotalBytes: number;
  intervalMs: number;
}

function int(env: Readonly<Record<string, string | undefined>>, key: string, def: number, min: number, max: number): number {
  const raw = env[key]?.trim();
  if (!raw) return def;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : def;
}

export function codeIndexConfig(env: Readonly<Record<string, string | undefined>>): CodeIndexConfig {
  const mode = (env['HIVE_CODE_INDEX'] ?? '').trim().toLowerCase();
  const off = ['off', '0', 'false', 'no', 'disabled'].includes(mode);
  return {
    enabled: !off,
    reason: off ? 'Turned off by the server admin (HIVE_CODE_INDEX=off)' : '',
    maxFileBytes: int(env, 'HIVE_CODE_INDEX_MAX_FILE_KB', 256, 1, 10_240) * 1024,
    maxFiles: int(env, 'HIVE_CODE_INDEX_MAX_FILES', 5000, 1, 200_000),
    maxTotalBytes: int(env, 'HIVE_CODE_INDEX_MAX_TOTAL_MB', 40, 1, 2000) * 1024 * 1024,
    intervalMs: int(env, 'HIVE_CODE_INDEX_INTERVAL_MIN', 15, 0, 7 * 24 * 60) * 60_000,
  };
}
