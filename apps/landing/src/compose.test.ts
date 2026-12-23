import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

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
    expect(compose.match(/^\s+ports:/gm)).toHaveLength(1);
  });

  it.each(['deploy/compose.yml', 'docker-compose.yml'])('%s starts the server with only the capabilities its entrypoint needs', (path) => {
    const compose = read(path);
    expect(compose.match(/no-new-privileges:true/g)).toHaveLength(2);
    expect(compose).toContain('cap_drop: [ALL]');
    expect(compose).toContain('cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, KILL, SETGID, SETPCAP, SETUID]');
    expect(compose).toContain('pids_limit:');
    expect(compose).toContain('HIVE_TRUST_PROXY_CUSTOM: ${HIVE_TRUST_PROXY:+1}');
  });
});
