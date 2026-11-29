import type { ProviderLoginStart } from '@hive/contracts';
import type { PluginLogger, ProviderUserContext } from '@hive/plugin-sdk';
import { openPeer } from './account.ts';
import { asRec, redact, type AppServerPeer } from './rpc.ts';

export class LoginError extends Error {
  override name = 'LoginError';
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

interface PendingLogin {
  loginId: string;
  peer: AppServerPeer;
  expiresAt: number;
  outcome: Promise<{ success: boolean; error: string | null }>;
  timer: NodeJS.Timeout;
}

/** how long a device code is valid (Codex: 15 min) */
const LOGIN_TTL_MS = 15 * 60_000;
/** `complete` waits this long for the browser confirmation before telling the user to finish it */
const COMPLETE_WAIT_MS = 20_000;

/**
 * ChatGPT sign-in with a device code (`account/login/start {type: chatgptDeviceCode}`): the user
 * opens the verification page, signs in and types the code Hive5 shows. Codex stores the login
 * in the user's CODEX_HOME when it completes. Nothing is ever entered on the user's behalf.
 */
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
    const peer = await openPeer(this.#bin(), ctx, {
      onNotification: (n) => {
        if (n.method !== 'account/login/completed') return;
        const p = n.params;
        const ev = { loginId: typeof p['loginId'] === 'string' ? p['loginId'] : null, success: p['success'] === true, error: typeof p['error'] === 'string' ? redact(p['error']) : null };
        if (loginId === null) early.push(ev);
        else if (ev.loginId === null || ev.loginId === loginId) settle(ev);
      },
      onExit: () => settle({ success: false, error: 'Proces logowania Codex zakończył się.' }),
    });
    let res: Record<string, unknown>;
    try {
      res = asRec(await peer.request('account/login/start', { type: 'chatgptDeviceCode' }, 30_000));
    } catch (err) {
      await peer.kill();
      throw new LoginError('start_failed', `Nie udało się rozpocząć logowania Codex: ${redact(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
    }
    const url = typeof res['verificationUrl'] === 'string' ? res['verificationUrl'] : null;
    const userCode = typeof res['userCode'] === 'string' ? res['userCode'] : null;
    loginId = typeof res['loginId'] === 'string' ? res['loginId'] : null;
    if (!url || !userCode || !loginId) {
      await peer.kill();
      throw new LoginError('start_failed', 'Codex nie zwrócił kodu logowania.');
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
      instructions: `Zaloguj się kontem ChatGPT i wpisz kod ${userCode}. Potem wróć tutaj i kliknij „Gotowe”.`,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  /** wait for the browser confirmation of the pending login (`code` is not used by device codes) */
  async complete(userId: string, loginId: string): Promise<void> {
    const p = this.#pending.get(userId);
    if (!p || p.loginId !== loginId) throw new LoginError('no_login', 'Logowanie wygasło albo nie zostało rozpoczęte — zacznij od nowa.');
    let timer: NodeJS.Timeout | undefined;
    const waited = await Promise.race([p.outcome, new Promise<null>((r) => (timer = setTimeout(() => r(null), this.#waitMs)))]);
    clearTimeout(timer);
    if (waited === null) throw new LoginError('not_confirmed', 'Codex nie potwierdził jeszcze logowania. Dokończ je w przeglądarce (wpisz kod) i kliknij „Gotowe” ponownie.');
    await this.cancel(userId);
    if (!waited.success) throw new LoginError('failed', waited.error ? `Logowanie Codex nie powiodło się: ${waited.error}` : 'Logowanie Codex nie powiodło się.');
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
