import { constants, existsSync, type Stats } from 'node:fs';
import { lstat, mkdir, open, realpath, rm, unlink } from 'node:fs/promises';
import { join, sep } from 'node:path';

export class UnsafePathError extends Error {
  override name = 'UnsafePathError';
}

const refuse = (message: string): never => {
  throw new UnsafePathError(message);
};

const FD_ANCHORS = process.platform === 'linux' && existsSync('/proc/self/fd');

function checkPart(part: string): void {
  if (!part || part === '.' || part === '..' || part.includes(sep) || part.includes('\0')) refuse(`Invalid path segment ${JSON.stringify(part)}`);
}

async function realRoot(root: string): Promise<string> {
  const info = await lstat(root).catch(() => null);
  if (!info?.isDirectory()) refuse('The workspace is not a plain directory');
  return realpath(root);
}

const exists = (err: unknown): boolean => err instanceof Error && 'code' in err && err.code === 'EEXIST';

async function inDir<T>(dir: string, fn: (base: string) => Promise<T>): Promise<T> {
  if (!FD_ANCHORS) return fn(dir);
  const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const base = `/proc/self/fd/${handle.fd}`;
    if ((await realpath(base)) !== dir) refuse('A workspace directory moved while Hive5 used it');
    return await fn(base);
  } finally {
    await handle.close();
  }
}

export async function realDirIn(root: string, parts: readonly string[], opts: { replaceLinks?: boolean } = {}): Promise<string> {
  let path = await realRoot(root);
  for (const part of parts) {
    checkPart(part);
    await inDir(path, async (base) => {
      const entry = join(base, part);
      let info = await lstat(entry).catch(() => null);
      if (info?.isSymbolicLink()) {
        if (!opts.replaceLinks) refuse(`${part} is a symbolic link`);
        await unlink(entry);
        info = null;
      }
      if (!info) {
        await mkdir(entry).catch((err: unknown) => {
          if (!exists(err)) throw err;
        });
        info = await lstat(entry);
      }
      if (!info.isDirectory()) refuse(`${part} is not a directory`);
    });
    path = join(path, part);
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

async function parentOf(root: string, parts: readonly string[]): Promise<{ dir: string; name: string } | null> {
  const name = parts.at(-1);
  if (name === undefined) return refuse('No file name');
  checkPart(name);
  const parent = parts.slice(0, -1);
  const real = await realRoot(root);
  if (parent.length) {
    const info = await lstatIn(root, parent);
    if (!info?.isDirectory()) return null;
  }
  const dir = join(real, ...parent);
  if ((await realpath(dir)) !== dir) return null;
  return { dir, name };
}

export async function readFileIn(root: string, parts: readonly string[], maxBytes: number): Promise<string | null> {
  const at = await parentOf(root, parts);
  if (!at) return null;
  return inDir(at.dir, async (base) => {
    const handle = await open(join(base, at.name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
    if (!handle) return null;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > maxBytes) return null;
      const buf = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
  });
}

export async function writeFileIn(root: string, parts: readonly string[], data: string | Uint8Array, mode = 0o644): Promise<string> {
  const name = parts.at(-1);
  if (name === undefined) return refuse('No file name');
  checkPart(name);
  const dir = await realDirIn(root, parts.slice(0, -1), { replaceLinks: true });
  await inDir(dir, async (base) => {
    const entry = join(base, name);
    const existing = await lstat(entry).catch(() => null);
    if (existing?.isSymbolicLink()) await unlink(entry);
    else if (existing && !existing.isFile()) refuse(`${name} is not a plain file`);
    const handle = await open(entry, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, mode);
    try {
      await handle.writeFile(data);
    } finally {
      await handle.close();
    }
  });
  return join(dir, name);
}

export async function removeIn(root: string, parts: readonly string[]): Promise<boolean> {
  let dir = await realRoot(root);
  for (const [i, part] of parts.entries()) {
    checkPart(part);
    const last = i === parts.length - 1;
    const done = await inDir(dir, async (base): Promise<boolean | null> => {
      const entry = join(base, part);
      const info = await lstat(entry).catch(() => null);
      if (!info) return false;
      if (info.isSymbolicLink()) {
        await unlink(entry);
        return true;
      }
      if (last) {
        await rm(entry, { recursive: true, force: true });
        return true;
      }
      return info.isDirectory() ? null : false;
    });
    if (done !== null) return done;
    dir = join(dir, part);
  }
  return false;
}
