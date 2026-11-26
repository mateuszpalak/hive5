import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProviderLoginStart } from '@hive/contracts';
import type { PluginLogger } from '@hive/plugin-sdk';
import { claudeEnv, shellQuote, stripTerminalCodes } from './cli.ts';

/**
 * Claude sign-in through the CLI (`claude auth login --claudeai`), driven from the server:
 *
 * 1. the CLI runs with the user's CLAUDE_CONFIG_DIR inside a pseudo terminal (`script`), because
 *    its "paste code" prompt only reads from a TTY;
 * 2. BROWSER points at a tiny script that records the URL instead of opening a browser on the
 *    server (the user is on another machine);
 * 3. the CLI prints a manual sign-in URL (redirects to a page that shows a code) and waits on
 *    "Paste code here if prompted >" — we hand that URL to the user;
 * 4. the user pastes the code in Hive; we type it into the PTY and wait for the CLI to exit 0,
 *    after which `.credentials.json` exists in the config dir.
 */

export const LOGIN_ARGS = ['auth', 'login', '--claudeai'] as const;
const MAX_OUTPUT = 64 * 1024;
const MAX_CODE_LENGTH = 2048;

export interface LoginLauncher {
  /** spawn `bin args…` with stdin/stdout/stderr pipes */
  spawn(opts: { bin: string; args: readonly string[]; env: Record<string, string>; cwd: string }): ChildProcess;
  /** line terminator typed after the pasted code */
  newline: string;
}

/** Runs the CLI in a pseudo terminal via util-linux / BSD `script`. */
export function ptyLauncher(platform: NodeJS.Platform = process.platform): LoginLauncher {
  return {
    newline: '\r',
    spawn({ bin, args, env, cwd }) {
      const line = ['exec', shellQuote(bin), ...args.map(shellQuote)].join(' ');
      const scriptArgs = platform === 'darwin' ? ['-q', '/dev/null', '/bin/sh', '-c', line] : ['-q', '-e', '-f', '-c', line, '/dev/null'];
      return spawn('script', scriptArgs, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    },
  };
}

/** Plain pipes (used in tests with a fake CLI, or where no `script` binary exists). */
export function pipeLauncher(): LoginLauncher {
  return {
    newline: '\n',
    spawn: ({ bin, args, env, cwd }) => spawn(bin, [...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true }),
  };
}

export function defaultLauncher(): LoginLauncher {
  const hasScript = ['/usr/bin/script', '/bin/script'].some((p) => existsSync(p));
  return hasScript && process.platform !== 'win32' ? ptyLauncher() : pipeLauncher();
}

export class LoginError extends Error {
  override name = 'LoginError';
  readonly code: 'no_link' | 'bad_code' | 'not_waiting' | 'expired' | 'refused' | 'not_saved';
  constructor(code: LoginError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/** Find the manual sign-in URL once the CLI shows its paste prompt. */
export function parseLoginPrompt(rawOutput: string): { url: string } | null {
  const text = stripTerminalCodes(rawOutput);
  if (!/paste (?:the authori[sz]ation )?code/i.test(text)) return null;
  for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    const url = URL.parse(match[0]);
    if (!url || url.username || url.password) continue;
    // the localhost-callback URL only works on the server itself; the printed one shows a code
    if (isLocalCallback(url)) continue;
    return { url: url.href };
  }
  return null;
}

function isLocalCallback(url: URL): boolean {
  const redirect = url.searchParams.get('redirect_uri');
  if (!redirect) return false;
  const r = URL.parse(redirect);
  return r !== null && ['localhost', '127.0.0.1', '[::1]'].includes(r.hostname);
}

/** First https URL the CLI handed to $BROWSER (fallback when no manual URL was printed). */
export function firstBrowserUrl(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const url = URL.parse(line.trim());
    if (url?.protocol === 'https:' && !url.username && !url.password) return url.href;
  }
  return null;
}

/**
 * Normalise what the user pasted: the code shown by claude.ai ("abc…#state"), with whitespace
 * trimmed; a pasted callback URL (`…?code=X&state=Y`) is converted to "X#Y".
 */
export function normalizeLoginCode(input: string): string {
  let value = input.trim();
  const asUrl = /^https?:\/\//i.test(value) ? URL.parse(value) : null;
  if (asUrl) {
    const code = asUrl.searchParams.get('code');
    const state = asUrl.searchParams.get('state');
    if (code) value = state ? `${code}#${state}` : code;
  }
  value = value.replace(/\s+/g, '');
  if (!value || value.length > MAX_CODE_LENGTH || [...value].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) {
    throw new LoginError('bad_code', 'Niepoprawny kod logowania — skopiuj cały kod ze strony Claude.');
  }
  return value;
}

/** Human readable reason from the CLI output after a failed login. */
export function loginFailureMessage(rawOutput: string): string {
  const text = stripTerminalCodes(rawOutput);
  if (/couldn.t save your login/i.test(text)) return 'Claude nie mógł zapisać logowania na serwerze (sprawdź uprawnienia katalogu danych).';
  if (/invalid (?:code|grant)|code (?:is )?(?:invalid|expired)|authorization failed|oauth error/i.test(text)) {
    return 'Kod został odrzucony przez Claude — mógł wygasnąć. Rozpocznij logowanie ponownie.';
  }
  const tail = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/paste code here/i.test(l))
    .slice(-3)
    .join(' ')
    .slice(-300);
  return tail ? `Logowanie nie powiodło się: ${tail}` : 'Logowanie nie powiodło się.';
}

interface PendingLogin {
  id: string;
  userId: string;
  configDir: string;
  child: ChildProcess;
  newline: string;
  output: string;
  tmp: string;
  expiresAt: number;
  timer: NodeJS.Timeout;
  exited: Promise<number | null>;
  submitted: boolean;
}

export interface LoginManagerOptions {
  bin: () => string;
  launcher?: LoginLauncher;
  log: PluginLogger;
  /** how long to wait for the URL + paste prompt (default 30 s) */
  promptTimeoutMs?: number;
  /** how long a started login stays valid (default 10 min) */
  loginTtlMs?: number;
  /** how long to wait for the CLI to finish after the code was typed (default 90 s) */
  exitTimeoutMs?: number;
  /** extra env for the child (tests) */
  env?: Record<string, string>;
}

/** One in-flight CLI login per user. */
export class ClaudeLoginManager {
  readonly #opts: Required<Omit<LoginManagerOptions, 'env' | 'launcher'>> & { env: Record<string, string>; launcher: LoginLauncher };
  readonly #pending = new Map<string, PendingLogin>();

  constructor(opts: LoginManagerOptions) {
    this.#opts = {
      promptTimeoutMs: 30_000,
      loginTtlMs: 10 * 60_000,
      exitTimeoutMs: 90_000,
      env: {},
      ...opts,
      launcher: opts.launcher ?? defaultLauncher(),
    };
  }

  isPending(userId: string): boolean {
    const p = this.#pending.get(userId);
    return p !== undefined && p.expiresAt > Date.now() && p.child.exitCode === null;
  }

  async start(userId: string, configDir: string): Promise<ProviderLoginStart> {
    await this.cancel(userId);
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    const tmp = await mkdtemp(join(tmpdir(), 'hive-claude-login-'));
    const browser = join(tmp, 'browser.sh');
    const page = join(tmp, 'page');
    await writeFile(browser, `#!/bin/sh\nprintf '%s\\n' "$1" >> ${shellQuote(page)}\n`, { mode: 0o700 });
    await chmod(browser, 0o700);

    const { launcher } = this.#opts;
    const env = claudeEnv(configDir, { BROWSER: browser, TERM: 'xterm-256color', COLUMNS: '500', ...this.#opts.env });
    let child: ChildProcess;
    try {
      child = launcher.spawn({ bin: this.#opts.bin(), args: LOGIN_ARGS, env, cwd: configDir });
    } catch (err) {
      await rm(tmp, { recursive: true, force: true });
      throw err;
    }
    child.stdin?.on('error', () => {});
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
      child.once('error', () => resolve(-1));
    });

    const id = randomUUID();
    const expiresAt = Date.now() + this.#opts.loginTtlMs;
    const pending: PendingLogin = {
      id,
      userId,
      configDir,
      child,
      newline: launcher.newline,
      output: '',
      tmp,
      expiresAt,
      exited,
      submitted: false,
      timer: setTimeout(() => void this.cancel(userId, id), this.#opts.loginTtlMs),
    };
    pending.timer.unref?.();
    const onData = (chunk: Buffer) => {
      if (pending.output.length < MAX_OUTPUT) pending.output += chunk.toString('utf8').slice(0, MAX_OUTPUT - pending.output.length);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    this.#pending.set(userId, pending);
    void exited.then(() => {
      // a login that exits by itself (already signed in, or failure) is no longer pending
      if (!pending.submitted && this.#pending.get(userId) === pending) void this.#cleanup(pending);
    });

    const url = await this.#waitForUrl(pending, page);
    if (!url) {
      const failure = loginFailureMessage(pending.output);
      await this.cancel(userId, id);
      throw new LoginError('no_link', pending.output ? failure : 'Claude CLI nie podał linku do logowania. Spróbuj ponownie.');
    }
    this.#opts.log.info({ userId }, 'claude login started');
    return {
      loginId: id,
      url,
      instructions: 'Otwórz link, zaloguj się na konto Claude, skopiuj wyświetlony kod i wklej go tutaj.',
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async #waitForUrl(p: PendingLogin, pageFile: string): Promise<string | null> {
    const deadline = Date.now() + this.#opts.promptTimeoutMs;
    while (Date.now() < deadline) {
      const parsed = parseLoginPrompt(p.output);
      if (parsed) return parsed.url;
      if (p.child.exitCode !== null || p.child.signalCode !== null) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    // Fallback: the URL given to $BROWSER (works only when the user is on the server machine).
    const parsed = parseLoginPrompt(p.output);
    if (parsed) return parsed.url;
    if (p.child.exitCode !== null) return null;
    const recorded = await readFile(pageFile, 'utf8').catch(() => '');
    return firstBrowserUrl(recorded);
  }

  /** Type the pasted code into the CLI and wait until it saved the credentials. */
  async complete(userId: string, loginId: string, rawCode: string): Promise<void> {
    const p = this.#pending.get(userId);
    if (!p || p.id !== loginId) throw new LoginError('not_waiting', 'To logowanie wygasło lub zostało anulowane. Rozpocznij je ponownie.');
    if (p.expiresAt <= Date.now()) {
      await this.cancel(userId, loginId);
      throw new LoginError('expired', 'Logowanie wygasło. Rozpocznij je ponownie.');
    }
    if (p.child.exitCode !== null || !p.child.stdin || p.child.stdin.destroyed) {
      await this.cancel(userId, loginId);
      throw new LoginError('not_waiting', 'Proces logowania Claude zakończył się. Rozpocznij logowanie ponownie.');
    }
    const code = normalizeLoginCode(rawCode);
    p.submitted = true;
    const before = p.output.length;
    p.child.stdin.write(`${code}${p.newline}`);

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.#opts.exitTimeoutMs);
    });
    const result = await Promise.race([p.exited, timeout]);
    clearTimeout(timer);
    const output = p.output.slice(Math.max(0, before - 200));
    await this.#cleanup(p);
    if (result === 'timeout') throw new LoginError('refused', 'Claude nie potwierdził logowania w wyznaczonym czasie. Spróbuj ponownie.');
    if (result !== 0) {
      const message = loginFailureMessage(output);
      throw new LoginError(/zapisać/.test(message) ? 'not_saved' : 'refused', message);
    }
    this.#opts.log.info({ userId }, 'claude login completed');
  }

  async cancel(userId: string, loginId?: string): Promise<void> {
    const p = this.#pending.get(userId);
    if (!p || (loginId && p.id !== loginId)) return;
    await this.#cleanup(p);
  }

  async #cleanup(p: PendingLogin): Promise<void> {
    if (this.#pending.get(p.userId) === p) this.#pending.delete(p.userId);
    clearTimeout(p.timer);
    await killTree(p.child);
    await rm(p.tmp, { recursive: true, force: true }).catch(() => {});
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#pending.values()].map((p) => this.#cleanup(p)));
  }
}

async function killTree(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, sig);
    } catch {
      child.kill(sig);
    }
  };
  signal('SIGTERM');
  const timer = setTimeout(() => signal('SIGKILL'), 2000);
  await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  clearTimeout(timer);
}
