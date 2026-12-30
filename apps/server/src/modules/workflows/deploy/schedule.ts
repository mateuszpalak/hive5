import type { IsoDate, SentryPeriod } from '@hive/contracts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const CLAIM_LEASE_MS = 10 * MINUTE;
export const LOOK_FOR_DEPLOY_MS = 72 * HOUR;
export const MAX_FAILURES = 5;
const SETTLE_MS = 10 * MINUTE;
const GIVE_UP_AFTER_WATCH_MS = 24 * HOUR;
const FIRST_LOOK_MS = 10 * MINUTE;
const LOOK_AGE_SHARE = 6;
const MAX_LOOK_MS = 6 * HOUR;
const LOOKS_PER_WATCH = 4;
const MIN_WATCH_STEP_MS = 30 * MINUTE;

const iso = (ms: number): IsoDate => new Date(ms).toISOString();

export function periodsOf(deployedAt: IsoDate, watchHours: number): { before: SentryPeriod; after: SentryPeriod } {
  const start = Math.floor(Date.parse(deployedAt) / HOUR) * HOUR;
  const length = (watchHours + 1) * HOUR;
  return { before: { from: iso(start - length), to: iso(start) }, after: { from: iso(start), to: iso(start + length) } };
}

export const isWatchOver = (afterEnd: IsoDate, now: number): boolean => now >= Date.parse(afterEnd) + SETTLE_MS;
export const isPastGivingUp = (afterEnd: IsoDate, now: number): boolean => now >= Date.parse(afterEnd) + GIVE_UP_AFTER_WATCH_MS;
export const isPastLooking = (mergedAt: IsoDate, now: number): boolean => now >= Date.parse(mergedAt) + LOOK_FOR_DEPLOY_MS;

export function nextLookForDeploy(mergedAt: IsoDate, now: number): IsoDate {
  const wait = Math.min(Math.max((now - Date.parse(mergedAt)) / LOOK_AGE_SHARE, FIRST_LOOK_MS), MAX_LOOK_MS);
  return iso(Math.min(now + wait, Math.max(Date.parse(mergedAt) + LOOK_FOR_DEPLOY_MS, now + FIRST_LOOK_MS)));
}

export function nextWatch(after: SentryPeriod, now: number): IsoDate {
  const step = Math.max((Date.parse(after.to) - Date.parse(after.from)) / LOOKS_PER_WATCH, MIN_WATCH_STEP_MS);
  const end = Date.parse(after.to) + SETTLE_MS;
  return iso(now + step >= end ? Math.max(end, now) : now + step);
}

export const afterFailure = (failures: number, now: number): IsoDate => iso(now + FIRST_LOOK_MS * 2 ** Math.min(failures, MAX_FAILURES));
