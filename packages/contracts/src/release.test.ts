import { describe, expect, it } from 'vitest';
import { compareReleaseVersions, lastSeenReleaseOf, parseReleaseVersion, releaseVersionSchema } from './release.ts';

describe('release versions (D77)', () => {
  it('parses semver with a pre-release and ignores build metadata', () => {
    expect(parseReleaseVersion('0.2.0')).toEqual({ major: 0, minor: 2, patch: 0, pre: [] });
    expect(parseReleaseVersion('1.10.3-preview.2+abc')).toEqual({ major: 1, minor: 10, patch: 3, pre: ['preview', '2'] });
    for (const bad of ['', '1', '1.2', 'v1.2.3', '01.2.3', '1.2.3.4', '1.2.x']) expect(parseReleaseVersion(bad), bad).toBeNull();
  });

  it('orders by semver precedence, numerically', () => {
    const sorted = ['1.0.0', '0.10.0', '0.2.0', '0.2.0-preview.10', '0.2.0-preview.2', '0.2.0-beta', '0.2.1', '0.9.9'].sort(compareReleaseVersions);
    expect(sorted).toEqual(['0.2.0-beta', '0.2.0-preview.2', '0.2.0-preview.10', '0.2.0', '0.2.1', '0.9.9', '0.10.0', '1.0.0']);
    expect(compareReleaseVersions('0.2.0', '0.2.0')).toBe(0);
    expect(compareReleaseVersions('0.2.0+a', '0.2.0+b')).toBe(0);
    expect(compareReleaseVersions('0.3.0', '0.2.9')).toBe(1);
    expect(compareReleaseVersions('1.0.0-rc.1', '1.0.0')).toBe(-1);
  });

  it('ranks a non-semver string below every version', () => {
    expect(compareReleaseVersions('garbage', '0.0.1')).toBe(-1);
    expect(compareReleaseVersions('0.0.1', 'garbage')).toBe(1);
  });

  it('validates the setting and reads it defensively', () => {
    expect(releaseVersionSchema.safeParse('0.2.0').success).toBe(true);
    expect(releaseVersionSchema.safeParse('latest').success).toBe(false);
    expect(releaseVersionSchema.safeParse(2).success).toBe(false);
    expect(lastSeenReleaseOf({ lastSeenRelease: '0.2.0' })).toBe('0.2.0');
    expect(lastSeenReleaseOf({ lastSeenRelease: 'nope' })).toBeNull();
    expect(lastSeenReleaseOf({})).toBeNull();
    expect(lastSeenReleaseOf(null)).toBeNull();
  });
});
