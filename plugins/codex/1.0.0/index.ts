import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProviderAccountStatus, ProviderLimits } from '@hive/contracts';
import { defineProviderPlugin, type PluginHost, type ProviderPlugin, type ProviderUserContext } from '@hive/plugin-sdk';
import { readLimits, readStatus, TtlCache, withPeer } from './account.ts';
import { requireCodexBinary, resolveCodexBinary } from './cli.ts';
import { normalizeRateLimits, unknownLimits } from './events.ts';
import { CodexLoginManager, LoginError } from './login.ts';
import { CodexSession } from './session.ts';

/**
 * Models offered in the agent form. `default` lets the user's Codex account choose (what
 * `model/list` marks as default); the others are the current Codex catalogue.
 */
export const CODEX_MODELS = [
  { id: 'default', label: 'Domyślny model Codex (zalecany)' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra (szybki)' },
  { id: 'gpt-6-luna', label: 'GPT-6-Luna (lekki)' },
];

export interface CodexProviderDeps {
  /** path of the codex CLI (default: resolved from HIVE_CODEX_BIN / PATH) */
  bin?: () => string;
  now?: () => number;
  login?: { ttlMs?: number; waitMs?: number };
}

const STATUS_TTL_MS = 60_000;
const LIMITS_TTL_MS = 4 * 60_000;

export function createCodexProvider(host: PluginHost, deps: CodexProviderDeps = {}): ProviderPlugin {
  const bin = deps.bin ?? (() => requireCodexBinary());
  const statuses = new TtlCache<ProviderAccountStatus>(STATUS_TTL_MS, deps.now);
  const limitsCache = new TtlCache<ProviderLimits>(LIMITS_TTL_MS, deps.now);
  const logins = new CodexLoginManager({ bin, log: host.log, ...deps.login });

  const missingCli = (): ProviderAccountStatus | null => {
    if (deps.bin || resolveCodexBinary()) return null;
    return {
      provider: 'codex',
      connected: false,
      error: 'Na serwerze nie ma programu „codex” (Codex CLI) — administrator musi go zainstalować (npm i -g @openai/codex) albo ustawić HIVE_CODEX_BIN.',
      checkedAt: new Date().toISOString(),
    };
  };

  async function status(ctx: ProviderUserContext): Promise<ProviderAccountStatus> {
    const missing = missingCli();
    if (missing) return missing;
    const s = statuses.get(ctx.userId) ?? (await readStatus(bin(), ctx));
    statuses.set(ctx.userId, s);
    return logins.isPending(ctx.userId) ? { ...s, pendingLogin: true } : s;
  }

  const pushRateLimits = (userId: string, snapshot: unknown): ProviderLimits | null => {
    if (!snapshot || typeof snapshot !== 'object') return null;
    const prev = limitsCache.last(userId);
    const merged = normalizeRateLimits(snapshot, prev);
    limitsCache.set(userId, merged);
    // Codex repeats the snapshot after every model request: report only changes
    const same = prev && JSON.stringify(prev.windows) === JSON.stringify(merged.windows) && !prev.stale;
    return same ? null : merged;
  };

  return {
    id: 'codex',
    name: 'Codex',
    models: CODEX_MODELS,
    login: {
      async start(ctx) {
        statuses.delete(ctx.userId);
        if (missingCli()) throw new LoginError('cli_missing', missingCli()!.error!);
        return logins.start(ctx);
      },
      async complete(ctx, input) {
        await logins.complete(ctx.userId, input.loginId);
        statuses.delete(ctx.userId);
        limitsCache.delete(ctx.userId);
        const s = await status(ctx);
        if (!s.connected) throw new LoginError('not_saved', s.error ?? 'Codex nie zapisał logowania. Spróbuj ponownie.');
        return s;
      },
    },
    status,
    async logout(ctx) {
      await logins.cancel(ctx.userId);
      try {
        await withPeer(bin(), ctx, (peer) => peer.request('account/logout', null, 15_000));
      } catch (err) {
        ctx.log.warn({ err }, 'codex account/logout failed; removing the stored login');
      }
      await rm(join(ctx.configDir, 'auth.json'), { force: true });
      statuses.delete(ctx.userId);
      limitsCache.delete(ctx.userId);
    },
    async limits(ctx, options): Promise<ProviderLimits> {
      const s = await status(ctx);
      if (!s.connected) return { provider: 'codex', windows: [], fetchedAt: new Date().toISOString(), stale: false };
      const cached = options?.force ? null : limitsCache.get(ctx.userId);
      if (cached) return cached;
      try {
        const fresh = await readLimits(bin(), ctx, limitsCache.last(ctx.userId));
        limitsCache.set(ctx.userId, fresh);
        return fresh;
      } catch (err) {
        ctx.log.warn({ err }, 'reading codex rate limits failed');
        // unknown is shown as „nieznane”, never as 0 %
        return { ...(limitsCache.last(ctx.userId) ?? unknownLimits()), stale: true };
      }
    },
    pushLimits(ctx, limits) {
      if (limits.provider === 'codex') limitsCache.set(ctx.userId, limits);
    },
    async createSession(ctx, options) {
      return new CodexSession(ctx, options, { bin: bin(), pushRateLimits });
    },
    async dispose() {
      await logins.dispose();
    },
  };
}

export default defineProviderPlugin((host) => createCodexProvider(host));
