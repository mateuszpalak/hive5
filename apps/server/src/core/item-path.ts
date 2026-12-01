import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { isItemRelativePath } from '@hive/contracts';

/**
 * PLQ-521: resolve a file named by a marketplace / plugin manifest (`entry`, `instructionsFile`,
 * `channelTemplate.canvas.entry`) inside the item's directory.
 *
 * - `invalid`: the name itself is not a relative path inside the item (`..`, absolute, `\`, NUL),
 * - `outside`: the name is fine, but the real path (symlinks resolved) leaves the item directory,
 * - `missing`: the directory or the file does not exist.
 *
 * Callers skip the item on `invalid` / `outside` and log a warning; `missing` keeps whatever the
 * caller did for a missing file before.
 */
export type ItemFileResult = { ok: true; path: string } | { ok: false; reason: 'invalid' | 'outside' | 'missing' };

function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

/** Join `entry` to `dir` and check that the real file stays inside the real `dir`. */
export async function resolveItemFile(dir: string, entry: string): Promise<ItemFileResult> {
  if (!isItemRelativePath(entry)) return { ok: false, reason: 'invalid' };
  const base = resolve(dir);
  const joined = resolve(base, entry);
  if (!isInside(base, joined)) return { ok: false, reason: 'invalid' };
  const realDir = await realpathOrNull(base);
  const realFile = await realpathOrNull(joined);
  if (realDir === null || realFile === null) return { ok: false, reason: 'missing' };
  if (!isInside(realDir, realFile)) return { ok: false, reason: 'outside' };
  return { ok: true, path: realFile };
}
