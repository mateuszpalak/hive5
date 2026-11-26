import { Cron } from 'croner';
import type { ScheduleTrigger, SchedulePreset } from './types.ts';

export const DEFAULT_TIMEZONE = 'Europe/Warsaw';
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Build the stored schedule trigger (cron + preset) from a UI preset. */
export function scheduleFromPreset(preset: SchedulePreset, opts: { cron?: string; timezone?: string } = {}): ScheduleTrigger {
  const timezone = opts.timezone ?? DEFAULT_TIMEZONE;
  switch (preset.type) {
    case 'daily':
    case 'weekdays': {
      const m = TIME_RE.exec(preset.time);
      if (!m) throw new Error(`Niepoprawna godzina: ${preset.time}`);
      const [, hh, mm] = m;
      const dow = preset.type === 'weekdays' ? '1-5' : '*';
      return { kind: 'schedule', cron: `${Number(mm)} ${Number(hh)} * * ${dow}`, timezone, preset };
    }
    case 'interval': {
      if (!Number.isInteger(preset.minutes) || preset.minutes < 1 || preset.minutes > 7 * 24 * 60) {
        throw new Error('Interwał musi wynosić od 1 minuty do 7 dni');
      }
      return { kind: 'schedule', cron: '* * * * *', timezone, preset };
    }
    case 'cron': {
      const cron = (opts.cron ?? '').trim();
      return { kind: 'schedule', cron, timezone, preset };
    }
  }
}

export interface CompiledSchedule {
  pattern: string;
  options: { timezone: string; interval?: number };
}

/** Pattern + croner options for a schedule trigger. Throws on invalid cron/timezone. */
export function compileSchedule(trigger: ScheduleTrigger): CompiledSchedule {
  const timezone = trigger.timezone || DEFAULT_TIMEZONE;
  const options: CompiledSchedule['options'] = { timezone };
  let pattern = trigger.cron.trim();
  if (trigger.preset?.type === 'interval') {
    pattern = '* * * * *';
    options.interval = trigger.preset.minutes * 60;
  }
  // validate (croner throws TypeError on bad patterns / timezones)
  const probe = new Cron(pattern, { ...options, paused: true });
  try {
    probe.nextRun();
  } finally {
    probe.stop();
  }
  return { pattern, options };
}

/** Polish validation message for a schedule, or null when valid. */
export function validateSchedule(trigger: ScheduleTrigger): string | null {
  if (!trigger.cron.trim()) return 'Podaj wyrażenie cron';
  try {
    Intl.DateTimeFormat('en-US', { timeZone: trigger.timezone || DEFAULT_TIMEZONE });
  } catch {
    return `Nieznana strefa czasowa: ${trigger.timezone}`;
  }
  try {
    const { pattern, options } = compileSchedule(trigger);
    const c = new Cron(pattern, { ...options, paused: true });
    const next = c.nextRun();
    c.stop();
    if (!next) return 'Harmonogram nigdy się nie uruchomi';
    return null;
  } catch (err) {
    return `Niepoprawne wyrażenie cron: ${(err as Error).message}`;
  }
}

/** Next fire times (for previews in the UI). */
export function nextRuns(trigger: ScheduleTrigger, count = 1, from: Date = new Date()): Date[] {
  try {
    const { pattern, options } = compileSchedule(trigger);
    if (options.interval) {
      // interval jobs: first run at the next full minute, then every `interval` seconds
      const step = options.interval * 1000;
      const start = Math.ceil((from.getTime() + 1) / 60_000) * 60_000;
      return Array.from({ length: count }, (_, i) => new Date(start + step * i));
    }
    const c = new Cron(pattern, { ...options, paused: true });
    const out = c.nextRuns(count, from);
    c.stop();
    return out;
  } catch {
    return [];
  }
}

/** The minute slot a fire belongs to (used to claim a run across instances). */
export function slotOf(date: Date): Date {
  return new Date(Math.floor(date.getTime() / 60_000) * 60_000);
}

/**
 * Keeps one croner job per enabled schedule automation. `fire` is called with the automation id
 * and the minute slot; it must be idempotent per slot (the engine claims the slot in the DB).
 */
export class Scheduler {
  readonly #jobs = new Map<string, { job: Cron; key: string }>();
  readonly #fire: (automationId: string, slot: Date) => Promise<void>;
  readonly #onError: (automationId: string, err: unknown) => void;
  #stopped = false;

  constructor(fire: (automationId: string, slot: Date) => Promise<void>, onError: (automationId: string, err: unknown) => void) {
    this.#fire = fire;
    this.#onError = onError;
  }

  /** Create/replace/remove the job of an automation. */
  sync(automationId: string, trigger: ScheduleTrigger | null, enabled: boolean): void {
    if (this.#stopped) return;
    const existing = this.#jobs.get(automationId);
    if (!trigger || !enabled) {
      if (existing) {
        existing.job.stop();
        this.#jobs.delete(automationId);
      }
      return;
    }
    const key = JSON.stringify([trigger.cron, trigger.timezone, trigger.preset]);
    if (existing?.key === key) return;
    existing?.job.stop();
    this.#jobs.delete(automationId);
    try {
      const { pattern, options } = compileSchedule(trigger);
      const job = new Cron(pattern, { ...options, protect: true, unref: true, name: `automation:${automationId}` }, async () => {
        try {
          await this.#fire(automationId, slotOf(new Date()));
        } catch (err) {
          this.#onError(automationId, err);
        }
      });
      this.#jobs.set(automationId, { job, key });
    } catch (err) {
      this.#onError(automationId, err);
    }
  }

  remove(automationId: string): void {
    this.sync(automationId, null, false);
  }

  nextRun(automationId: string): Date | null {
    return this.#jobs.get(automationId)?.job.nextRun() ?? null;
  }

  has(automationId: string): boolean {
    return this.#jobs.has(automationId);
  }

  get size(): number {
    return this.#jobs.size;
  }

  stop(): void {
    this.#stopped = true;
    for (const { job } of this.#jobs.values()) job.stop();
    this.#jobs.clear();
  }
}
