import { createHash } from 'node:crypto';
import { MANIFEST_FILE } from '@hive/plugin-sdk/node';

/**
 * Same algorithm as `hashPluginDir` (@hive/plugin-sdk/node) but over in-memory files, so org
 * items stored in the database get the hash their materialized directory would have.
 */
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
