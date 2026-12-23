import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hashPluginDir, MANIFEST_FILE } from '@hive/plugin-sdk/node';

export async function pinPlugin(dir: string): Promise<void> {
  const path = join(dir, MANIFEST_FILE);
  const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  await writeFile(path, JSON.stringify({ ...manifest, sha256: await hashPluginDir(dir) }));
}
