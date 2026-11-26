import { Cron } from 'croner';
import { compileSchedule } from './schedule.ts';
import type { CatchUpPolicy, ScheduleTrigger } from './types.ts';

export const DEFAULT_CATCH_UP: CatchUpPolicy = 'once';
/** `all` never replays more than this many ticks (a week of hourly ticks would flood agents) */
export const MAX_CATCH_UP_RUNS = 24;
/**
 * A tick counts as missed only when it is this old and still unclaimed: the live scheduler claims
 * its slot within milliseconds, so the watchdog never races it.
 */
export const CATCH_UP_GRACE_MS = 90_000;
const SCAN_LIMIT = 10_000;

export const CATCH_UP_LABELS: Record<CatchUpPolicy, string> = {
  skip: 'Pomiń pominięte uruchomienia',
  once: 'Uruchom raz',
  all: 'Uruchom wszystkie pominięte',
};

export function catchUpPolicy(trigger: ScheduleTrigger): CatchUpPolicy {
  return trigger.catchUp === 'skip' || trigger.catchUp === 'all' ? trigger.catchUp : DEFAULT_CATCH_UP;
}

export interface MissedTicks {
  /** missed fire times, oldest first (at most `limit`, the most recent ones) */
  slots: Date[];
  /** how many ticks were missed in total */
  total: number;
}

/**
 * Ticks of `trigger` in (since, now - grace]: the ones nobody fired because the server was down
 * or asleep. `since` = max(last fired slot, schedule anchor).
 */
export function missedTicks(trigger: ScheduleTrigger, since: Date, now: Date, limit = MAX_CATCH_UP_RUNS): MissedTicks {
  const until = now.getTime() - CATCH_UP_GRACE_MS;
  if (until <= since.getTime()) return { slots: [], total: 0 };
  let compiled;
  try {
    compiled = compileSchedule(trigger);
  } catch {
    return { slots: [], total: 0 };
  }
  const all: number[] = [];
  let total = 0;
  if (compiled.options.interval) {
    // interval jobs tick every N seconds from the last fire
    const step = compiled.options.interval * 1000;
    total = Math.floor((until - since.getTime()) / step);
    const first = Math.max(1, total - limit + 1);
    for (let k = first; k <= total; k++) all.push(since.getTime() + k * step);
    return { slots: all.map((t) => new Date(Math.floor(t / 60_000) * 60_000)), total };
  }
  const cron = new Cron(compiled.pattern, { timezone: compiled.options.timezone, paused: true });
  try {
    let cursor: Date | null = cron.nextRun(since);
    while (cursor && cursor.getTime() <= until && total < SCAN_LIMIT) {
      if (cursor.getTime() > since.getTime()) {
        total++;
        all.push(cursor.getTime());
        if (all.length > limit) all.shift();
      }
      cursor = cron.nextRun(cursor);
    }
  } finally {
    cron.stop();
  }
  return { slots: all.map((t) => new Date(t)), total };
}

/** Which ticks to run for a policy (empty for `skip`). */
export function ticksToRun(policy: CatchUpPolicy, missed: MissedTicks): Date[] {
  if (missed.total === 0 || policy === 'skip') return [];
  if (policy === 'once') return [missed.slots.at(-1)!];
  return missed.slots;
}
