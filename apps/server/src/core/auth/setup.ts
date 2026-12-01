import { createHash, timingSafeEqual } from 'node:crypto';
import { SETUP_TOKEN_PREFIX } from '@hive/contracts';
import type { Logger } from '../logger.ts';
import { randomToken } from './tokens.ts';

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/**
 * PLQ-523 (D50): the one-time setup token that guards the first-admin setup. Only its SHA-256 is
 * kept, in memory (never in the database, never in an error), and checks compare digests in
 * constant time. It is usable only while the server has no users; once the first admin exists it
 * is dropped for good.
 */
export class SetupToken {
  #hash: Buffer | null;

  private constructor(hash: Buffer | null) {
    this.#hash = hash;
  }

  /** a server that is already set up: no token */
  static none(): SetupToken {
    return new SetupToken(null);
  }

  /**
   * The token of a server without users: `HIVE_SETUP_TOKEN` when set (not logged, the operator
   * has it), otherwise a fresh `hive_setup_<32 random bytes, base64url>` that is logged once.
   */
  static forFreshServer(configured: string, log: Pick<Logger, 'warn'>): SetupToken {
    if (configured) {
      log.warn('Hive5 has no users yet: create the first admin with the setup token from HIVE_SETUP_TOKEN');
      return new SetupToken(sha256(configured));
    }
    const value = randomToken(32, SETUP_TOKEN_PREFIX);
    // logged on purpose, once: on a fresh server the operator needs it to create the first admin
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

  /** the first admin exists: the token never works again */
  revoke(): void {
    this.#hash = null;
  }
}
