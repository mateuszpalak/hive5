import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { isItemRelativePath } from '@hive/contracts';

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
