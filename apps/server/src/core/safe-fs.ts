import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, realpath, rm, unlink } from 'node:fs/promises';
import { join, sep } from 'node:path';

export class UnsafePathError extends Error {
  override name = 'UnsafePathError';
}

const refuse = (message: string): never => {
  throw new UnsafePathError(message);
};

function checkPart(part: string): void {
  if (!part || part === '.' || part === '..' || part.includes(sep) || part.includes('\0')) refuse(`Invalid path segment ${JSON.stringify(part)}`);
}

async function realRoot(root: string): Promise<string> {
  const info = await lstat(root).catch(() => null);
  if (!info?.isDirectory()) refuse('The workspace is not a plain directory');
  const real = await realpath(root);
  return real;
}

const missing = (err: unknown): boolean => err instanceof Error && 'code' in err && (err.code === 'ENOENT' || err.code === 'EEXIST');

export async function realDirIn(root: string, parts: readonly string[], opts: { replaceLinks?: boolean } = {}): Promise<string> {
  let path = await realRoot(root);
  for (const part of parts) {
    checkPart(part);
    path = join(path, part);
    let info = await lstat(path).catch(() => null);
    if (info?.isSymbolicLink()) {
      if (!opts.replaceLinks) refuse(`${part} is a symbolic link`);
      await unlink(path);
      info = null;
    }
    if (!info) {
      await mkdir(path).catch((err: unknown) => {
        if (!missing(err)) throw err;
      });
      info = await lstat(path);
    }
    if (!info.isDirectory()) refuse(`${part} is not a directory`);
  }
  if ((await realpath(path)) !== path) refuse('A workspace directory moved while Hive5 used it');
  return path;
}

export async function lstatIn(root: string, parts: readonly string[]): Promise<Stats | null> {
  let path = await realRoot(root);
  for (const [i, part] of parts.entries()) {
    checkPart(part);
    path = join(path, part);
    const info = await lstat(path).catch(() => null);
    if (!info) return null;
    if (i === parts.length - 1) return info;
    if (info.isSymbolicLink() || !info.isDirectory()) return null;
  }
  return lstat(path);
}

export async function readFileIn(root: string, parts: readonly string[], maxBytes: number): Promise<string | null> {
  const info = await lstatIn(root, parts);
  if (!info?.isFile() || info.size > maxBytes) return null;
  const handle = await open(join(await realRoot(root), ...parts), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!handle) return null;
  try {
    const buf = Buffer.alloc(Math.min(info.size, maxBytes));
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

export async function writeFileIn(root: string, parts: readonly string[], data: string | Uint8Array, mode = 0o644): Promise<string> {
  const name = parts.at(-1);
  if (name === undefined) return refuse('No file name');
  checkPart(name);
  const dir = await realDirIn(root, parts.slice(0, -1), { replaceLinks: true });
  const path = join(dir, name);
  const existing = await lstat(path).catch(() => null);
  if (existing?.isSymbolicLink()) await unlink(path);
  else if (existing && !existing.isFile()) refuse(`${name} is not a plain file`);
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, mode);
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
  return path;
}

export async function removeIn(root: string, parts: readonly string[]): Promise<boolean> {
  let path = await realRoot(root);
  for (const [i, part] of parts.entries()) {
    checkPart(part);
    path = join(path, part);
    const info = await lstat(path).catch(() => null);
    if (!info) return false;
    if (info.isSymbolicLink()) {
      await unlink(path);
      return true;
    }
    if (i < parts.length - 1 && !info.isDirectory()) return false;
  }
  await rm(path, { recursive: true, force: true });
  return true;
}
