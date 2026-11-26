import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { parseManifest, type Manifest } from './manifest.ts';

export const MANIFEST_FILE = 'manifest.json';

async function listFiles(dir: string, root = dir): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full, root)));
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join('/'));
  }
  return out;
}

/**
 * SHA-256 over every file of a version dir except manifest.json, in sorted path order:
 * sha256( for each file: path + "\0" + bytes + "\0" ).
 */
export async function hashPluginDir(dir: string): Promise<string> {
  const files = (await listFiles(dir)).filter((f) => f !== MANIFEST_FILE).sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file);
    hash.update('\0');
    hash.update(await readFile(join(dir, file)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/** Read and validate `<dir>/manifest.json`. */
export async function readManifest(dir: string): Promise<Manifest> {
  const raw = await readFile(join(dir, MANIFEST_FILE), 'utf8');
  return parseManifest(JSON.parse(raw));
}

export class IntegrityError extends Error {
  readonly dir: string;
  readonly expected: string;
  readonly actual: string;
  constructor(dir: string, expected: string, actual: string) {
    super(`Niezgodna suma SHA-256 dla ${dir}: oczekiwano ${expected}, jest ${actual}`);
    this.name = 'IntegrityError';
    this.dir = dir;
    this.expected = expected;
    this.actual = actual;
  }
}

/** Validate manifest and, when it declares sha256, verify the content hash. */
export async function readVerifiedManifest(dir: string): Promise<{ manifest: Manifest; sha256: string }> {
  const manifest = await readManifest(dir);
  const sha256 = await hashPluginDir(dir);
  if (manifest.sha256 && manifest.sha256 !== sha256) throw new IntegrityError(dir, manifest.sha256, sha256);
  return { manifest, sha256 };
}
