import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const entrypoint = join(dirname(fileURLToPath(import.meta.url)), '../docker/hive-entrypoint.sh');
const COMPOSE_DEFAULT = 'loopback,uniquelocal';
const runsAsUserOnLinux = existsSync('/proc/net/route') && process.getuid?.() !== 0;

function trustedProxies(env: Record<string, string>): string {
  const run = spawnSync('sh', [entrypoint, 'sh', '-c', 'printf %s "$HIVE_TRUST_PROXY"'], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', ...env } });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout;
}

function defaultGateway(): string | null {
  const route = readFileSync('/proc/net/route', 'utf8')
    .split('\n')
    .map((line) => line.split('\t'))
    .find((columns) => columns[1] === '00000000');
  return route?.[2] ? [...Buffer.from(route[2], 'hex').reverse()].join('.') : null;
}

describe.runIf(runsAsUserOnLinux)('HIVE_TRUST_PROXY in the server image (D159)', () => {
  it('trusts only loopback and the default gateway when compose passes its own default', () => {
    const gateway = defaultGateway();
    expect(trustedProxies({ HIVE_TRUST_PROXY: COMPOSE_DEFAULT, HIVE_TRUST_PROXY_CUSTOM: '' })).toBe(gateway ? `loopback,${gateway}` : 'loopback');
  });

  it('keeps a value from .env, also when it equals the compose default', () => {
    expect(trustedProxies({ HIVE_TRUST_PROXY: '10.0.0.7', HIVE_TRUST_PROXY_CUSTOM: '1' })).toBe('10.0.0.7');
    expect(trustedProxies({ HIVE_TRUST_PROXY: COMPOSE_DEFAULT, HIVE_TRUST_PROXY_CUSTOM: '1' })).toBe(COMPOSE_DEFAULT);
  });

  it('changes nothing for a compose file from before the marker', () => {
    expect(trustedProxies({ HIVE_TRUST_PROXY: COMPOSE_DEFAULT })).toBe(COMPOSE_DEFAULT);
  });
});
