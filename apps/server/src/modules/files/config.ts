import type { FilesLimits } from '@hive/contracts';
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_MESSAGE_MAX } from '@hive/contracts';
import { DEFAULT_SIGNED_URL_TTL_S, MAX_SIGNED_URL_TTL_S } from './signing.ts';

/**
 * File limits from the environment (module-local until HiveConfig gets a `files` section):
 *
 *   HIVE_ATTACHMENT_MAX_BYTES     max size of one upload (default 25 MiB, hard cap 1 GiB)
 *   HIVE_ATTACHMENT_URL_TTL_S     lifetime of signed download links (default 300 s, max 24 h)
 */
export type { FilesLimits } from '@hive/contracts';

const HARD_MAX_BYTES = 1024 * 1024 * 1024;

export function filesLimitsFromEnv(env: Record<string, string | undefined> = process.env): FilesLimits {
  const int = (v: string | undefined, def: number, min: number, max: number) => {
    const n = v && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN;
    return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def;
  };
  return {
    maxBytes: int(env['HIVE_ATTACHMENT_MAX_BYTES'], ATTACHMENT_MAX_BYTES, 1, HARD_MAX_BYTES),
    perMessage: ATTACHMENTS_PER_MESSAGE_MAX,
    signedUrlTtlSeconds: int(env['HIVE_ATTACHMENT_URL_TTL_S'], DEFAULT_SIGNED_URL_TTL_S, 10, MAX_SIGNED_URL_TTL_S),
  };
}
