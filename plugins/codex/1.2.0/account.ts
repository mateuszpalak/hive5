import { mkdir } from 'node:fs/promises';
import type { ProviderAccountStatus, ProviderLimits } from '@hive/contracts';
import type { ProviderUserContext } from '@hive/plugin-sdk';
import { appServerArgs, codexEnv } from './cli.ts';
import { normalizeRateLimits } from './events.ts';
import { AppServerPeer, asRec, redact, type PeerHandlers } from './rpc.ts';

const CLIENT_INFO = { name: 'hive5', title: 'Hive5', version: '1.0.0' };
const PROBE_TIMEOUT_MS = 20_000;

/** A short-lived `codex app-server` bound to the user's CODEX_HOME (status, limits, login). */
export async function openPeer(bin: string, ctx: ProviderUserContext, handlers: PeerHandlers = {}): Promise<AppServerPeer> {
  await mkdir(ctx.configDir, { recursive: true, mode: 0o700 });
  const peer = new AppServerPeer({ bin, args: appServerArgs(), cwd: ctx.configDir, env: codexEnv(ctx.configDir) }, handlers);
  try {
    await peer.request('initialize', { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: false, requestAttestation: false } }, PROBE_TIMEOUT_MS);
    peer.notify('initialized');
    return peer;
  } catch (err) {
    await peer.kill();
    throw err;
  }
}

export async function withPeer<T>(bin: string, ctx: ProviderUserContext, fn: (peer: AppServerPeer) => Promise<T>): Promise<T> {
  const peer = await openPeer(bin, ctx);
  try {
    return await fn(peer);
  } finally {
    await peer.kill();
  }
}

const PLAN_LABEL: Record<string, string> = { free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' };

/** `account/read` → Hive5 account status (which login Codex uses). */
export function accountStatus(result: unknown, now = new Date().toISOString()): ProviderAccountStatus {
  const account = asRec(result)['account'];
  if (account === null || account === undefined) return { provider: 'codex', connected: false, error: 'Not logged in to Codex: connect the account.', checkedAt: now };
  const a = asRec(account);
  switch (a['type']) {
    case 'chatgpt': {
      const plan = typeof a['planType'] === 'string' ? (PLAN_LABEL[a['planType']] ?? a['planType']) : undefined;
      return {
        provider: 'codex',
        connected: true,
        account: {
          ...(typeof a['email'] === 'string' ? { email: a['email'] } : {}),
          ...(plan ? { plan: `ChatGPT ${plan}` } : {}),
          ...(typeof a['workspaceName'] === 'string' ? { organization: a['workspaceName'] } : {}),
        },
        checkedAt: now,
      };
    }
    case 'apiKey':
      return { provider: 'codex', connected: true, account: { plan: 'OpenAI API key' }, checkedAt: now };
    default:
      return { provider: 'codex', connected: true, account: { plan: String(a['type'] ?? 'other account') }, checkedAt: now };
  }
}

export async function readStatus(bin: string, ctx: ProviderUserContext): Promise<ProviderAccountStatus> {
  try {
    return await withPeer(bin, ctx, async (peer) => accountStatus(await peer.request('account/read', { refreshToken: false }, PROBE_TIMEOUT_MS)));
  } catch (err) {
    return {
      provider: 'codex',
      connected: false,
      error: `Could not check the Codex account: ${redact(err instanceof Error ? err.message : String(err)).slice(0, 300)}`,
      checkedAt: new Date().toISOString(),
    };
  }
}

export async function readLimits(bin: string, ctx: ProviderUserContext, prev: ProviderLimits | null): Promise<ProviderLimits> {
  return withPeer(bin, ctx, async (peer) => {
    const res = await peer.request('account/rateLimits/read', null, PROBE_TIMEOUT_MS);
    return normalizeRateLimits(asRec(res)['rateLimits'], prev);
  });
}

/** Small per-user cache with a TTL (status / limits reads spawn a process). */
export class TtlCache<T> {
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #items = new Map<string, { value: T; at: number }>();
  constructor(ttlMs: number, now: () => number = Date.now) {
    this.#ttlMs = ttlMs;
    this.#now = now;
  }
  get(key: string): T | null {
    const e = this.#items.get(key);
    return e && this.#now() - e.at < this.#ttlMs ? e.value : null;
  }
  /** the last value regardless of age */
  last(key: string): T | null {
    return this.#items.get(key)?.value ?? null;
  }
  set(key: string, value: T): void {
    this.#items.set(key, { value, at: this.#now() });
  }
  delete(key: string): void {
    this.#items.delete(key);
  }
}
