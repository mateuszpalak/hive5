import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GATED_RUNNER_FEATURES, GATED_SERVER_CAPABILITIES, gateExpired, oldestSupportedRelease, parseReleaseVersion } from '@hive/contracts';

const appVersion = (JSON.parse(readFileSync(new URL('../apps/web/package.json', import.meta.url), 'utf8')) as { version: string }).version;
const gates: [string, string][] = Object.entries({ ...GATED_SERVER_CAPABILITIES, ...GATED_RUNNER_FEATURES });

describe('compatibility gates (D147)', () => {
  it('supports the current minor version and the previous one', () => {
    expect(oldestSupportedRelease('0.3.4')).toBe('0.2.0');
    expect(oldestSupportedRelease('1.0.0')).toBeNull();
    expect(gateExpired('0.1.1', '0.2.9')).toBe(false);
    expect(gateExpired('0.1.1', '0.3.0')).toBe(true);
    expect(gateExpired('0.2.0', '0.3.0')).toBe(true);
    expect(gateExpired('0.2.1', '0.3.0')).toBe(false);
  });

  it.each(gates)('%s, added in %s, is still needed by a supported version (expired: remove the gate and its entry)', (_id, introducedIn) => {
    expect(parseReleaseVersion(introducedIn)).not.toBeNull();
    expect(gateExpired(introducedIn, appVersion)).toBe(false);
  });
});
