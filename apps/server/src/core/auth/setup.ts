import { createHash, timingSafeEqual } from 'node:crypto';
import { SETUP_TOKEN_PREFIX } from '@hive/contracts';
import type { Logger } from '../logger.ts';
import { randomToken } from './tokens.ts';

const sha256 = (value: string) => createHash('sha256').update(value).digest();

export class SetupToken {
  #hash: Buffer | null;

  private constructor(hash: Buffer | null) {
    this.#hash = hash;
  }

  static none(): SetupToken {
    return new SetupToken(null);
  }

  static forFreshServer(configured: string, log: Pick<Logger, 'warn'>): SetupToken {
    if (configured) {
      log.warn('Hive5 has no users yet: create the first admin with the setup token from HIVE_SETUP_TOKEN');
      return new SetupToken(sha256(configured));
    }
    const value = randomToken(32, SETUP_TOKEN_PREFIX);
    log.warn(`Hive5 has no users yet. One-time setup token for the first admin (a new one is generated on every restart until then): ${value}`);
    return new SetupToken(sha256(value));
  }

  get active(): boolean {
    return this.#hash !== null;
  }

  matches(candidate: string): boolean {
    if (!this.#hash || candidate.length > 200) return false;
    return timingSafeEqual(sha256(candidate), this.#hash);
  }

  revoke(): void {
    this.#hash = null;
  }
}
