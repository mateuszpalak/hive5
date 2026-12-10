import { createHash } from 'node:crypto';
import { MANIFEST_FILE } from '@hive/plugin-sdk/node';

export function hashFiles(files: Record<string, string | Uint8Array>): string {
  const hash = createHash('sha256');
  for (const path of Object.keys(files)
    .filter((p) => p !== MANIFEST_FILE)
    .sort()) {
    hash.update(path);
    hash.update('\0');
    hash.update(files[path]!);
    hash.update('\0');
  }
  return hash.digest('hex');
}
