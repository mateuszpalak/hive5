import { z } from 'zod';
import type { UserSettings } from './user-settings.ts';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

export const releaseVersionSchema = z.string().max(64).regex(SEMVER);

export interface ReleaseVersion {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

export function parseReleaseVersion(version: string): ReleaseVersion | null {
  const m = SEMVER.exec(version.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

function comparePre(a: string[], b: string[]): number {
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
    if (xn) return -1;
    if (yn) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function compareReleaseVersions(a: string, b: string): number {
  const x = parseReleaseVersion(a);
  const y = parseReleaseVersion(b);
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  return Math.sign(x.major - y.major || x.minor - y.minor || x.patch - y.patch || comparePre(x.pre, y.pre));
}

export function oldestSupportedRelease(current: string): string | null {
  const v = parseReleaseVersion(current);
  return v && v.minor > 0 ? `${v.major}.${v.minor - 1}.0` : null;
}

export function gateExpired(introducedIn: string, current: string): boolean {
  const oldest = oldestSupportedRelease(current);
  return oldest !== null && compareReleaseVersions(introducedIn, oldest) <= 0;
}

export function lastSeenReleaseOf(settings: Pick<UserSettings, 'lastSeenRelease'> | null | undefined): string | null {
  const v = settings?.lastSeenRelease;
  return typeof v === 'string' && parseReleaseVersion(v) ? v : null;
}
