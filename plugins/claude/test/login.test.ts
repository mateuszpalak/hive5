import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PluginHost, ProviderPlugin, ProviderUserContext } from '@hive/plugin-sdk';
import { createClaudeProvider } from '../0.1.0/index.ts';
import { existsSync } from 'node:fs';
import { ClaudeLoginManager, firstBrowserUrl, LoginError, loginFailureMessage, normalizeLoginCode, parseLoginPrompt, pipeLauncher, ptyLauncher } from '../0.1.0/login.ts';
import { readAccountStatus } from '../0.1.0/credentials.ts';

const FAKE = join(import.meta.dirname, 'fake-claude.mjs');
const log = { debug() {}, info() {}, warn() {}, error() {} };

describe('login prompt parsing', () => {
  const url = 'https://claude.ai/oauth/authorize?zABC';
  const real = `Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\x1b]8;;${url}\x07\x1b[94m${url}\x1b[39m\x1b]8;;\x07\r\nPaste code here if prompted > `;

  it('extracts the manual URL once the paste prompt appears', () => {
    expect(parseLoginPrompt(real)).toEqual({ url });
    expect(parseLoginPrompt(real.replace('Paste code here if prompted > ', ''))).toBeNull();
  });

  it('skips localhost callback URLs', () => {
    const local = 'https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcallback';
    expect(parseLoginPrompt(`${local}\nPaste code here > `)).toBeNull();
    expect(parseLoginPrompt(`${local}\n${url}\nPaste code here > `)).toEqual({ url });
  });

  it('reads the URL handed to $BROWSER', () => {
    expect(firstBrowserUrl('garbage\nhttp://x\nhttps://a.example/b?c=1\n')).toBe('https://a.example/b?c=1');
    expect(firstBrowserUrl('')).toBeNull();
  });

  it('normalises pasted codes', () => {
    expect(normalizeLoginCode('  abc#def \n')).toBe('abc#def');
    expect(normalizeLoginCode('https://platform.claude.com/oauth/code/callback?code=XYZ&state=ST')).toBe('XYZ#ST');
    expect(() => normalizeLoginCode('   ')).toThrow(LoginError);
    expect(() => normalizeLoginCode('a'.repeat(3000))).toThrow(/Invalid login code/);
  });

  it('explains failures in plain words', () => {
    expect(loginFailureMessage('OAuth error: Invalid code')).toMatch(/rejected the code/);
    expect(loginFailureMessage("We couldn't save your login")).toMatch(/could not save the login/);
    expect(loginFailureMessage('')).toBe('The login failed.');
  });
});

describe('claude provider login flow (fake CLI)', () => {
  let root: string;
  let provider: ProviderPlugin;
  let ctx: ProviderUserContext;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'hive-claude-test-'));
    const host: PluginHost = {
      manifest: {} as PluginHost['manifest'],
      dir: root,
      dataDir: root,
      hiveDataDir: root,
      log,
      baseUrl: 'http://localhost',
    };
    provider = createClaudeProvider(host, {
      bin: () => FAKE,
      launcher: pipeLauncher(),
      loginTimeouts: { promptTimeoutMs: 5000, exitTimeoutMs: 5000 },
      readUsage: async () => [{ id: 'five_hour', label: '5h', usedPercent: 12, resetsAt: null }],
    });
  });
  afterEach(async () => {
    await provider.logout(ctx).catch(() => {});
  });
  afterAll(async () => {
    await provider.dispose?.();
    await rm(root, { recursive: true, force: true });
  });

  const newCtx = (id: string) => (ctx = { userId: id, configDir: join(root, 'users', id, 'claude'), log });

  it('starts a login, shows the URL and completes with a pasted code', async () => {
    newCtx('u1');
    expect((await provider.status(ctx)).connected).toBe(false);
    const start = await provider.login.start(ctx);
    expect(start.url).toBe('https://claude.ai/oauth/authorize?zFAKE123');
    expect(Date.parse(start.expiresAt)).toBeGreaterThan(Date.now());
    expect((await provider.status(ctx)).pendingLogin).toBe(true);

    const status = await provider.login.complete(ctx, { loginId: start.loginId, code: ' good-code#state ' });
    expect(status).toMatchObject({ connected: true, account: { email: 'ala@example.com', plan: 'Max', organization: 'Ala Org' } });
    expect((await provider.status(ctx)).pendingLogin).toBeUndefined();

    const limits = await provider.limits(ctx);
    expect(limits.windows[0]).toMatchObject({ id: 'five_hour', usedPercent: 12 });

    await provider.logout(ctx);
    expect((await provider.status(ctx)).connected).toBe(false);
    expect((await provider.limits(ctx)).windows).toEqual([]);
  });

  it('rejects a wrong code with a readable error', async () => {
    newCtx('u2');
    const start = await provider.login.start(ctx);
    await expect(provider.login.complete(ctx, { loginId: start.loginId, code: 'bad#code' })).rejects.toThrow(/rejected the code/);
    await expect(provider.login.complete(ctx, { loginId: start.loginId, code: 'good-code#state' })).rejects.toMatchObject({ code: 'not_waiting' });
  });

  it('rejects unknown login ids and a new start replaces the previous one', async () => {
    newCtx('u3');
    const first = await provider.login.start(ctx);
    const second = await provider.login.start(ctx);
    expect(second.loginId).not.toBe(first.loginId);
    await expect(provider.login.complete(ctx, { loginId: first.loginId, code: 'good-code#state' })).rejects.toMatchObject({ code: 'not_waiting' });
    await expect(provider.login.complete(ctx, { loginId: second.loginId, code: 'good-code#state' })).resolves.toMatchObject({ connected: true });
  });
});

describe('login start failures', () => {
  it('reports a login folder that cannot be created without the server path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hive-claude-prepare-'));
    const blocker = join(root, 'blocker');
    await writeFile(blocker, '');
    const manager = new ClaudeLoginManager({ bin: () => FAKE, launcher: pipeLauncher(), log, promptTimeoutMs: 5000, exitTimeoutMs: 5000 });
    try {
      const err: unknown = await manager.start('u', join(blocker, 'claude')).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LoginError);
      expect(err).toMatchObject({ code: 'start_failed', message: 'Could not prepare the Claude login files on the server.' });
    } finally {
      await manager.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports a Claude CLI that cannot be started as start_failed without the server path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hive-claude-spawn-'));
    const missing = join(root, 'no-such-dir', 'claude');
    const manager = new ClaudeLoginManager({ bin: () => missing, launcher: pipeLauncher(), log, promptTimeoutMs: 5000, exitTimeoutMs: 5000 });
    try {
      const err: unknown = await manager.start('u', join(root, 'claude')).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LoginError);
      expect(err).toMatchObject({ code: 'start_failed' });
      expect(err instanceof Error && err.message).toMatch(/^Could not start the Claude login: .*ENOENT/);
      expect(err instanceof Error && err.message).not.toContain(root);
    } finally {
      await manager.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe.runIf(process.platform === 'linux' && existsSync('/usr/bin/script'))('login through a pseudo terminal', () => {
  it('types the code into the PTY', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hive-claude-pty-'));
    const manager = new ClaudeLoginManager({ bin: () => FAKE, launcher: ptyLauncher(), log, promptTimeoutMs: 5000, exitTimeoutMs: 5000 });
    try {
      const configDir = join(root, 'claude');
      const start = await manager.start('u', configDir);
      expect(start.url).toBe('https://claude.ai/oauth/authorize?zFAKE123');
      await manager.complete('u', start.loginId, 'good-code#state');
      expect((await readAccountStatus(configDir)).connected).toBe(true);
    } finally {
      await manager.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});
