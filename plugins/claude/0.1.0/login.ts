import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProviderLoginStart } from '@hive/contracts';
import { ProviderError, safeErrorText, type PluginLogger } from '@hive/plugin-sdk';
import { claudeEnv, shellQuote, stripTerminalCodes } from './cli.ts';

export const LOGIN_ARGS = ['auth', 'login', '--claudeai'] as const;
const MAX_OUTPUT = 64 * 1024;
const MAX_CODE_LENGTH = 2048;

export interface LoginLauncher {
  spawn(opts: { bin: string; args: readonly string[]; env: Record<string, string>; cwd: string }): ChildProcess;
  newline: string;
}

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

export type ClaudeLoginErrorCode = 'no_link' | 'bad_code' | 'not_waiting' | 'expired' | 'refused' | 'not_saved' | 'start_failed';

export class LoginError extends ProviderError {
  override name = 'LoginError';
  constructor(code: ClaudeLoginErrorCode, message: string) {
    super(code, message);
  }
}

const START_FAILURE_MAX_CHARS = 300;

const PREPARE_FAILED = 'Could not prepare the Claude login files on the server.';

async function prepareLoginFiles(configDir: string): Promise<{ tmp: string; browser: string; page: string }> {
  let tmp: string | null = null;
  try {
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    tmp = await mkdtemp(join(tmpdir(), 'hive-claude-login-'));
    const browser = join(tmp, 'browser.sh');
    const page = join(tmp, 'page');
    await writeFile(browser, `#!/bin/sh\nprintf '%s\\n' "$1" >> ${shellQuote(page)}\n`, { mode: 0o700 });
    await chmod(browser, 0o700);
    return { tmp, browser, page };
  } catch {
    if (tmp) await rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw new LoginError('start_failed', PREPARE_FAILED);
  }
}

function startFailed(err: unknown): LoginError {
  return new LoginError('start_failed', `Could not start the Claude login: ${safeErrorText(err, START_FAILURE_MAX_CHARS)}`);
}

export function parseLoginPrompt(rawOutput: string): { url: string } | null {
  const text = stripTerminalCodes(rawOutput);
  if (!/paste (?:the authori[sz]ation )?code/i.test(text)) return null;
  for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    const url = URL.parse(match[0]);
    if (!url || url.username || url.password) continue;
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

export function firstBrowserUrl(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const url = URL.parse(line.trim());
    if (url?.protocol === 'https:' && !url.username && !url.password) return url.href;
  }
  return null;
}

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
    throw new LoginError('bad_code', 'Invalid login code: copy the whole code from the Claude page.');
  }
  return value;
}

export function loginFailureMessage(rawOutput: string): string {
  const text = stripTerminalCodes(rawOutput);
  if (/couldn.t save your login/i.test(text)) return 'Claude could not save the login on the server (check the permissions of the data directory).';
  if (/invalid (?:code|grant)|code (?:is )?(?:invalid|expired)|authorization failed|oauth error/i.test(text)) {
    return 'Claude rejected the code; it may have expired. Start the login again.';
  }
  const tail = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/paste code here/i.test(l))
    .slice(-3)
    .join(' ')
    .slice(-300);
  return tail ? `The login failed: ${tail}` : 'The login failed.';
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
  spawnError: Error | null;
}

export interface LoginManagerOptions {
  bin: () => string;
  launcher?: LoginLauncher;
  log: PluginLogger;
  promptTimeoutMs?: number;
  loginTtlMs?: number;
  exitTimeoutMs?: number;
  env?: Record<string, string>;
}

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
    const { tmp, browser, page } = await prepareLoginFiles(configDir);

    const { launcher } = this.#opts;
    const env = claudeEnv(configDir, { BROWSER: browser, TERM: 'xterm-256color', COLUMNS: '500', ...this.#opts.env });
    let child: ChildProcess;
    try {
      child = launcher.spawn({ bin: this.#opts.bin(), args: LOGIN_ARGS, env, cwd: configDir });
    } catch (err) {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
      if (err instanceof ProviderError) throw err;
      throw startFailed(err);
    }
    child.stdin?.on('error', () => {});
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
      child.on('error', (err) => {
        pending.spawnError ??= err;
        resolve(-1);
      });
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
      spawnError: null,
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
      if (!pending.submitted && this.#pending.get(userId) === pending) void this.#cleanup(pending);
    });

    const url = await this.#waitForUrl(pending, page);
    if (!url && pending.spawnError) {
      const failure = pending.spawnError;
      await this.cancel(userId, id);
      throw startFailed(failure);
    }
    if (!url) {
      const failure = loginFailureMessage(pending.output);
      await this.cancel(userId, id);
      throw new LoginError('no_link', pending.output ? failure : 'The Claude CLI did not give a login link. Try again.');
    }
    this.#opts.log.info({ userId }, 'claude login started');
    return {
      loginId: id,
      url,
      instructions: 'Open the link, sign in to your Claude account, copy the code shown and paste it here.',
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async #waitForUrl(p: PendingLogin, pageFile: string): Promise<string | null> {
    const deadline = Date.now() + this.#opts.promptTimeoutMs;
    while (Date.now() < deadline) {
      const parsed = parseLoginPrompt(p.output);
      if (parsed) return parsed.url;
      if (p.spawnError || p.child.exitCode !== null || p.child.signalCode !== null) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const parsed = parseLoginPrompt(p.output);
    if (parsed) return parsed.url;
    if (p.spawnError || p.child.exitCode !== null) return null;
    const recorded = await readFile(pageFile, 'utf8').catch(() => '');
    return firstBrowserUrl(recorded);
  }

  async complete(userId: string, loginId: string, rawCode: string): Promise<void> {
    const p = this.#pending.get(userId);
    if (!p || p.id !== loginId) throw new LoginError('not_waiting', 'This login has expired or was cancelled. Start it again.');
    if (p.expiresAt <= Date.now()) {
      await this.cancel(userId, loginId);
      throw new LoginError('expired', 'The login has expired. Start it again.');
    }
    if (p.child.exitCode !== null || !p.child.stdin || p.child.stdin.destroyed) {
      await this.cancel(userId, loginId);
      throw new LoginError('not_waiting', 'The Claude login process ended. Start the login again.');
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
    if (result === 'timeout') throw new LoginError('refused', 'Claude did not confirm the login in time. Try again.');
    if (result !== 0) {
      const message = loginFailureMessage(output);
      throw new LoginError(/could not save the login/.test(message) ? 'not_saved' : 'refused', message);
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
