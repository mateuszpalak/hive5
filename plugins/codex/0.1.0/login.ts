import { mkdir } from 'node:fs/promises';
import type { ProviderLoginStart } from '@hive/contracts';
import { ProviderError, safeErrorText, type PluginLogger, type ProviderErrorCode, type ProviderUserContext } from '@hive/plugin-sdk';
import { openPeer } from './account.ts';
import { asRec, redact, type AppServerPeer } from './rpc.ts';

export class LoginError extends ProviderError {
  override name = 'LoginError';
  constructor(code: ProviderErrorCode, message: string) {
    super(code, message);
  }
}

const START_FAILURE_MAX_CHARS = 300;

function startFailed(err: unknown): LoginError {
  return new LoginError('start_failed', `Could not start the Codex login: ${safeErrorText(err, START_FAILURE_MAX_CHARS)}`);
}

interface PendingLogin {
  loginId: string;
  peer: AppServerPeer;
  expiresAt: number;
  outcome: Promise<{ success: boolean; error: string | null }>;
  timer: NodeJS.Timeout;
}

const LOGIN_TTL_MS = 15 * 60_000;
const COMPLETE_WAIT_MS = 20_000;

export class CodexLoginManager {
  readonly #bin: () => string;
  readonly #log: PluginLogger;
  readonly #pending = new Map<string, PendingLogin>();
  readonly #ttlMs: number;
  readonly #waitMs: number;

  constructor(opts: { bin: () => string; log: PluginLogger; ttlMs?: number; waitMs?: number }) {
    this.#bin = opts.bin;
    this.#log = opts.log;
    this.#ttlMs = opts.ttlMs ?? LOGIN_TTL_MS;
    this.#waitMs = opts.waitMs ?? COMPLETE_WAIT_MS;
  }

  isPending(userId: string): boolean {
    return this.#pending.has(userId);
  }

  async start(ctx: ProviderUserContext): Promise<ProviderLoginStart> {
    await this.cancel(ctx.userId);
    let settle: (v: { success: boolean; error: string | null }) => void = () => {};
    const outcome = new Promise<{ success: boolean; error: string | null }>((r) => (settle = r));
    let loginId: string | null = null;
    const early: { loginId: string | null; success: boolean; error: string | null }[] = [];
    await mkdir(ctx.configDir, { recursive: true, mode: 0o700 }).catch(() => {
      throw new LoginError('start_failed', 'Could not prepare the Codex login folder on the server.');
    });
    const peer = await openPeer(this.#bin(), ctx, {
      onNotification: (n) => {
        if (n.method !== 'account/login/completed') return;
        const p = n.params;
        const ev = { loginId: typeof p['loginId'] === 'string' ? p['loginId'] : null, success: p['success'] === true, error: typeof p['error'] === 'string' ? redact(p['error']) : null };
        if (loginId === null) early.push(ev);
        else if (ev.loginId === null || ev.loginId === loginId) settle(ev);
      },
      onExit: () => settle({ success: false, error: 'The Codex login process ended.' }),
    }).catch((err: unknown) => {
      throw err instanceof ProviderError ? err : startFailed(err);
    });
    let res: Record<string, unknown>;
    try {
      res = asRec(await peer.request('account/login/start', { type: 'chatgptDeviceCode' }, 30_000));
    } catch (err) {
      await peer.kill();
      throw startFailed(err);
    }
    const url = typeof res['verificationUrl'] === 'string' ? res['verificationUrl'] : null;
    const userCode = typeof res['userCode'] === 'string' ? res['userCode'] : null;
    loginId = typeof res['loginId'] === 'string' ? res['loginId'] : null;
    if (!url || !userCode || !loginId) {
      await peer.kill();
      throw new LoginError('start_failed', 'Codex did not return a login code.');
    }
    for (const ev of early) if (ev.loginId === null || ev.loginId === loginId) settle(ev);
    const expiresAt = Date.now() + this.#ttlMs;
    const timer = setTimeout(() => void this.cancel(ctx.userId), this.#ttlMs);
    timer.unref?.();
    this.#pending.set(ctx.userId, { loginId, peer, expiresAt, outcome, timer });
    return {
      loginId,
      url,
      userCode,
      mode: 'device_code',
      instructions: `Sign in with your ChatGPT account and enter the code ${userCode}. Then come back here and click "Done".`,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async complete(userId: string, loginId: string): Promise<void> {
    const p = this.#pending.get(userId);
    if (!p || p.loginId !== loginId) throw new LoginError('no_login', 'The login has expired or was not started: start again.');
    let timer: NodeJS.Timeout | undefined;
    const waited = await Promise.race([p.outcome, new Promise<null>((r) => (timer = setTimeout(() => r(null), this.#waitMs)))]);
    clearTimeout(timer);
    if (waited === null) throw new LoginError('not_confirmed', 'Codex has not confirmed the login yet. Finish it in the browser (enter the code) and click "Done" again.');
    await this.cancel(userId);
    if (!waited.success) throw new LoginError('failed', waited.error ? `The Codex login failed: ${waited.error}` : 'The Codex login failed.');
  }

  async cancel(userId: string): Promise<void> {
    const p = this.#pending.get(userId);
    if (!p) return;
    this.#pending.delete(userId);
    clearTimeout(p.timer);
    await p.peer.request('account/login/cancel', { loginId: p.loginId }, 3_000).catch(() => {});
    await p.peer.kill().catch((err: unknown) => this.#log.debug({ err }, 'codex login process kill failed'));
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#pending.keys()].map((u) => this.cancel(u)));
  }
}
