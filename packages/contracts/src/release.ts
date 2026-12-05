import { z } from 'zod';
import type { UserSettings } from './domain.ts';

/**
 * D77: release versions and "What's new". The app version is one semver for the desktop app and
 * the web bundle (`apps/desktop/package.json`, injected into the web build as `__APP_VERSION__`).
 * `UserSettings.lastSeenRelease` is the newest version whose "What's new" this person has seen (or
 * skipped as a brand-new user); it only moves forward.
 */

/** `MAJOR.MINOR.PATCH` with an optional pre-release (`0.3.0-preview.1`); build metadata (`+…`) is ignored */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/** `UserSettings.lastSeenRelease`: a semver, validated on every settings write */
export const releaseVersionSchema = z.string().max(64).regex(SEMVER);

export interface ReleaseVersion {
  major: number;
  minor: number;
  patch: number;
  /** pre-release identifiers (`['preview', '1']`); empty for a release */
  pre: string[];
}

/** The parts of a semver string, or null when it is not one. */
export function parseReleaseVersion(version: string): ReleaseVersion | null {
  const m = SEMVER.exec(version.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

function comparePre(a: string[], b: string[]): number {
  // a release ranks above its pre-releases (1.0.0-rc.1 < 1.0.0)
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) - Number(y);
    if (xn) return -1; // numeric identifiers rank below alphanumeric ones
    if (yn) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Semver precedence: negative when `a` is older than `b`, 0 when equal, positive when newer.
 * A string that is not a semver ranks below every version (and equal to another such string).
 */
export function compareReleaseVersions(a: string, b: string): number {
  const x = parseReleaseVersion(a);
  const y = parseReleaseVersion(b);
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  return Math.sign(x.major - y.major || x.minor - y.minor || x.patch - y.patch || comparePre(x.pre, y.pre));
}

/** The stored `lastSeenRelease`, or null when absent or not a semver. */
export function lastSeenReleaseOf(settings: Pick<UserSettings, 'lastSeenRelease'> | null | undefined): string | null {
  const v = settings?.lastSeenRelease;
  return typeof v === 'string' && parseReleaseVersion(v) ? v : null;
}
