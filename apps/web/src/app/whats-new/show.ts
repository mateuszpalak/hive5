import { compareReleaseVersions, parseReleaseVersion } from '@hive/contracts';
import type { Release } from './releases';

/**
 * D77: when "What's new" shows, after sign-in.
 *
 * - **No `lastSeenRelease` yet** (a brand-new person; people who signed in before D77 got `0.1.0`
 *   from migration 034): `stamp` the running version and show nothing. First-run onboarding
 *   greets them instead.
 * - **Otherwise** `show` every release newer than the last seen one and not newer than the running
 *   app, newest first (several skipped versions: the newest open, the older ones folded below).
 * - **Nothing to show** (the same version, an older build, a version without an entry): `none`.
 *
 * Dismissing the dialog stores the running version, so it shows once per person per version.
 */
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

/** Every release up to the running version, newest first (the /whats-new page). */
export function releasesUpTo(releases: readonly Release[], current: string): Release[] {
  return releases.filter((r) => compareReleaseVersions(r.version, current) <= 0).sort((a, b) => compareReleaseVersions(b.version, a.version));
}
