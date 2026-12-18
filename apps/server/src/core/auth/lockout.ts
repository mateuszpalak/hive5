export const LOCKOUT_FAILURES = 10;
export const LOCKOUT_WINDOW_MS = 15 * 60_000;
const MAX_TRACKED_ACCOUNTS = 10_000;

interface Attempts {
  failures: number;
  firstAt: number;
  lockedUntil: number;
}

export class LoginLockout {
  readonly #attempts = new Map<string, Attempts>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  #key(email: string): string {
    return email.trim().toLowerCase();
  }

  lockedForMs(email: string): number {
    const entry = this.#attempts.get(this.#key(email));
    if (!entry) return 0;
    return Math.max(0, entry.lockedUntil - this.#now());
  }

  recordFailure(email: string): void {
    const key = this.#key(email);
    const now = this.#now();
    const current = this.#attempts.get(key);
    const entry = current && now - current.firstAt < LOCKOUT_WINDOW_MS ? current : { failures: 0, firstAt: now, lockedUntil: 0 };
    entry.failures += 1;
    if (entry.failures >= LOCKOUT_FAILURES) entry.lockedUntil = now + LOCKOUT_WINDOW_MS;
    this.#attempts.delete(key);
    this.#attempts.set(key, entry);
    this.#prune(now);
  }

  recordSuccess(email: string): void {
    this.#attempts.delete(this.#key(email));
  }

  #prune(now: number): void {
    for (const [key, entry] of this.#attempts) {
      if (this.#attempts.size <= MAX_TRACKED_ACCOUNTS && now - entry.firstAt < LOCKOUT_WINDOW_MS) break;
      if (entry.lockedUntil <= now) this.#attempts.delete(key);
      else if (this.#attempts.size > MAX_TRACKED_ACCOUNTS) this.#attempts.delete(key);
    }
  }
}
