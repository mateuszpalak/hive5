import { createHmac, timingSafeEqual } from 'node:crypto';

export const DEFAULT_SIGNED_URL_TTL_S = 300;
export const MAX_SIGNED_URL_TTL_S = 24 * 3600;

export class UrlSigner {
  readonly #key: Buffer;
  readonly #now: () => number;

  constructor(secret: string, opts: { now?: () => number } = {}) {
    if (!secret) throw new Error('UrlSigner needs a secret');
    this.#key = createHmac('sha256', secret).update('hive:files:signed-url:v1').digest();
    this.#now = opts.now ?? Date.now;
  }

  #mac(path: string, exp: number, scope: string): string {
    return createHmac('sha256', this.#key).update(`${path}\n${exp}\n${scope}`).digest('base64url');
  }

  sign(path: string, opts: { ttlSeconds?: number; scope?: string } = {}): { url: string; expiresAt: string } {
    if (!path.startsWith('/') || path.includes('?')) throw new Error('sign() expects a path without query');
    const ttl = Math.min(Math.max(Math.round(opts.ttlSeconds ?? DEFAULT_SIGNED_URL_TTL_S), 1), MAX_SIGNED_URL_TTL_S);
    const exp = Math.floor(this.#now() / 1000) + ttl;
    const scope = opts.scope ?? '';
    const q = new URLSearchParams({ exp: String(exp), sig: this.#mac(path, exp, scope) });
    if (scope) q.set('scope', scope);
    return { url: `${path}?${q.toString()}`, expiresAt: new Date(exp * 1000).toISOString() };
  }

  verify(path: string, query: { exp?: unknown; sig?: unknown; scope?: unknown }): boolean {
    const exp = typeof query.exp === 'string' && /^\d{1,12}$/.test(query.exp) ? Number(query.exp) : NaN;
    if (!Number.isFinite(exp) || typeof query.sig !== 'string') return false;
    if (exp * 1000 < this.#now()) return false;
    if (exp * 1000 > this.#now() + (MAX_SIGNED_URL_TTL_S + 60) * 1000) return false;
    const scope = typeof query.scope === 'string' ? query.scope : '';
    const expected = Buffer.from(this.#mac(path, exp, scope));
    const given = Buffer.from(query.sig);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }
}
