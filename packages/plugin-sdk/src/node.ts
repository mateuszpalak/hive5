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

export async function readManifest(dir: string): Promise<Manifest> {
  const raw = await readFile(join(dir, MANIFEST_FILE), 'utf8');
  return parseManifest(JSON.parse(raw));
}

export class IntegrityError extends Error {
  readonly dir: string;
  readonly expected: string;
  readonly actual: string;
  constructor(dir: string, expected: string, actual: string) {
    super(`SHA-256 mismatch for ${dir}: expected ${expected}, got ${actual}`);
    this.name = 'IntegrityError';
    this.dir = dir;
    this.expected = expected;
    this.actual = actual;
  }
}

export class UnverifiablePluginError extends Error {
  constructor(dir: string, problem: string) {
    super(`Cannot verify the code in ${dir}: ${problem}`);
    this.name = 'UnverifiablePluginError';
  }
}

const HARMLESS_LEFTOVERS = new Set(['.DS_Store']);

async function firstUnhashedEntry(dir: string): Promise<string | null> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (HARMLESS_LEFTOVERS.has(entry.name)) continue;
    if (entry.name === 'node_modules' || entry.name.startsWith('.') || !(entry.isDirectory() || entry.isFile())) return entry.name;
    const nested = entry.isDirectory() ? await firstUnhashedEntry(join(dir, entry.name)) : null;
    if (nested) return `${entry.name}/${nested}`;
  }
  return null;
}

export async function assertVerifiableCode(dir: string, manifest: Pick<Manifest, 'kind' | 'sha256'>): Promise<void> {
  if (manifest.kind !== 'provider' && manifest.kind !== 'app') return;
  if (!manifest.sha256) throw new UnverifiablePluginError(dir, 'the manifest has no sha256');
  const unhashed = await firstUnhashedEntry(dir);
  if (unhashed) throw new UnverifiablePluginError(dir, `"${unhashed}" is not covered by the sha256`);
}

export async function readVerifiedManifest(dir: string): Promise<{ manifest: Manifest; sha256: string }> {
  const manifest = await readManifest(dir);
  await assertVerifiableCode(dir, manifest);
  const sha256 = await hashPluginDir(dir);
  if (manifest.sha256 && manifest.sha256 !== sha256) throw new IntegrityError(dir, manifest.sha256, sha256);
  return { manifest, sha256 };
}
