import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

// PLQ-524: https://hive5.run/compose.yml is what the VPS installer and the desktop app download, so
// it must be exactly deploy/compose.yml (edit that one, then copy it to apps/landing/public).
describe('compose.yml served by the landing page', () => {
  it('is identical to deploy/compose.yml', () => {
    expect(read('apps/landing/public/compose.yml'), 'run: cp deploy/compose.yml apps/landing/public/compose.yml').toBe(read('deploy/compose.yml'));
  });

  it('keeps the contract other installers rely on', () => {
    const compose = read('deploy/compose.yml');
    expect(compose).toContain('image: ghcr.io/mateuszpalak/hive5-server:${HIVE_IMAGE_TAG:-latest}');
    expect(compose).toContain("- '${HIVE_BIND:-127.0.0.1}:${HIVE_PORT:-3000}:3560'");
    expect(compose).toContain('POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?');
    expect(compose).toContain('HIVE_SETUP_TOKEN: ${HIVE_SETUP_TOKEN:-}');
    expect(compose).toContain('HIVE_BASE_URL: ${HIVE_PUBLIC_URL:-');
    // Postgres is reachable only inside the compose network: the only published port is the server's
    expect(compose.match(/^\s+ports:/gm)).toHaveLength(1);
  });
});
