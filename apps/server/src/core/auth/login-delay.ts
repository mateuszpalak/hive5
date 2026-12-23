import { isIPv6 } from 'node:net';
import { sm } from '@hive/contracts';
import { HttpError } from '../errors.ts';

export const FREE_FAILURES = 4;
export const FIRST_DELAY_MS = 5_000;
export const MAX_DELAY_MS = 15 * 60_000;
export const FORGET_AFTER_MS = 60 * 60_000;
const MAX_TRACKED_PAIRS = 10_000;
const MS_PER_SECOND = 1_000;
const MS_PER_MINUTE = 60_000;
const IPV6_GROUPS = 8;
const IPV6_NETWORK_GROUPS = 4;

interface Attempts {
  failures: number;
  lastAt: number;
}

export function delayAfter(failures: number): number {
  if (failures <= FREE_FAILURES) return 0;
  return Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** (failures - FREE_FAILURES - 1));
}

export function clientNetwork(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return mapped;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail] = ip.split('%')[0]!.split('::');
  const left = head.split(':').filter(Boolean);
  const right = (tail ?? '').split(':').filter(Boolean);
  const zeros = Array<string>(Math.max(0, IPV6_GROUPS - left.length - right.length)).fill('0');
  const network = [...left, ...zeros, ...right].slice(0, IPV6_NETWORK_GROUPS);
  return `${network.map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

export class LoginDelay {
  readonly #attempts = new Map<string, Attempts>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  #key(email: string, source: string): string {
    return `${email.trim().toLowerCase()}\n${source}`;
  }

  #waitMs(key: string): number {
    const entry = this.#attempts.get(key);
    return entry ? Math.max(0, entry.lastAt + delayAfter(entry.failures) - this.#now()) : 0;
  }

  assertMayTry(email: string, source: string): void {
    const waitMs = this.#waitMs(this.#key(email, source));
    if (waitMs <= 0) return;
    const wait =
      waitMs < MS_PER_MINUTE ? sm('tooManyLoginAttemptsSeconds', { seconds: Math.ceil(waitMs / MS_PER_SECOND) }) : sm('tooManyLoginAttempts', { minutes: Math.ceil(waitMs / MS_PER_MINUTE) });
    throw new HttpError(429, 'rate_limited', wait);
  }

  recordFailure(email: string, source: string): void {
    const key = this.#key(email, source);
    const now = this.#now();
    const current = this.#attempts.get(key);
    const remembered = current && now - current.lastAt < FORGET_AFTER_MS ? current.failures : 0;
    this.#attempts.delete(key);
    this.#attempts.set(key, { failures: remembered + 1, lastAt: now });
    this.#prune(now);
  }

  recordSuccess(email: string, source: string): void {
    this.#attempts.delete(this.#key(email, source));
  }

  #prune(now: number): void {
    for (const [key, entry] of this.#attempts) {
      if (this.#attempts.size <= MAX_TRACKED_PAIRS && now - entry.lastAt < FORGET_AFTER_MS) break;
      this.#attempts.delete(key);
    }
  }
}
