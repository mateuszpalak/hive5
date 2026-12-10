import { compareReleaseVersions, parseReleaseVersion } from '@hive/contracts';
import type { Release } from './releases';

export type WhatsNewDecision = { kind: 'none' } | { kind: 'stamp'; version: string } | { kind: 'show'; releases: Release[] };

export function unseenReleases(releases: readonly Release[], current: string, lastSeen: string): Release[] {
  return releases.filter((r) => compareReleaseVersions(r.version, lastSeen) > 0 && compareReleaseVersions(r.version, current) <= 0).sort((a, b) => compareReleaseVersions(b.version, a.version));
}

export function whatsNewFor(releases: readonly Release[], current: string, lastSeen: string | null): WhatsNewDecision {
  if (!parseReleaseVersion(current)) return { kind: 'none' };
  if (lastSeen === null) return { kind: 'stamp', version: current };
  const unseen = unseenReleases(releases, current, lastSeen);
  return unseen.length > 0 ? { kind: 'show', releases: unseen } : { kind: 'none' };
}

export function releasesUpTo(releases: readonly Release[], current: string): Release[] {
  return releases.filter((r) => compareReleaseVersions(r.version, current) <= 0).sort((a, b) => compareReleaseVersions(b.version, a.version));
}
