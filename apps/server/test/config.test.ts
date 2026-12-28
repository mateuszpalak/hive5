import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ModuleManifest } from '@hive/contracts';
import { loadConfig as loadRawConfig, resolveDatabaseUrl, SERVER_SRC } from '../src/core/config.ts';
import { readManifest } from '../src/core/modules.ts';
import { parseModuleSettings } from '../src/core/settings.ts';

const base = { NODE_ENV: 'development', DATABASE_URL: '', HIVE_DATABASE_HOST: '', POSTGRES_USER: 'hive', POSTGRES_PASSWORD: '', POSTGRES_DB: 'hive' };
const prodSecret = 'x'.repeat(40);
const loadConfig = (env: NodeJS.ProcessEnv) => loadRawConfig(env['NODE_ENV'] === 'production' ? env : { SESSION_SECRET: prodSecret, ...env });

describe('database URL', () => {
  it('falls back to the dev default only outside production', () => {
    expect(resolveDatabaseUrl(base)).toBe('postgres://hive:hive@127.0.0.1:5442/hive');
    expect(() => resolveDatabaseUrl({ ...base, NODE_ENV: 'production' })).toThrow(/required/);
  });

  it('refuses the default or a short password in production', () => {
    expect(() => resolveDatabaseUrl({ ...base, NODE_ENV: 'production', DATABASE_URL: 'postgres://hive:hive@db:5432/hive' })).toThrow(/default/);
    expect(() => resolveDatabaseUrl({ ...base, NODE_ENV: 'production', DATABASE_URL: 'postgres://hive@db:5432/hive' })).toThrow(/default/);
    expect(resolveDatabaseUrl({ ...base, NODE_ENV: 'production', DATABASE_URL: 'postgres://hive:0123456789abcdef0123@db:5432/hive' })).toContain('@db:5432');
  });

  it('assembles the URL from HIVE_DATABASE_HOST and a password from the secrets file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hive-cfg-'));
    const file = join(dir, 'secrets.env');
    writeFileSync(file, `POSTGRES_PASSWORD=0123456789abcdef0123\nDATABASE_URL=postgres://hive:old@127.0.0.1:5442/hive\nSESSION_SECRET=${prodSecret}\n`);
    const config = loadConfig({ NODE_ENV: 'production', HIVE_SECRETS_FILE: file, HIVE_DATABASE_HOST: 'hive-postgres:5432', DATABASE_URL: '' });
    expect(config.databaseUrl).toBe('postgres://hive:0123456789abcdef0123@hive-postgres:5432/hive');
    expect(() => loadConfig({ NODE_ENV: 'production', SESSION_SECRET: prodSecret, HIVE_DATABASE_HOST: 'hive-postgres:5432' })).toThrow(/POSTGRES_PASSWORD/);
  });
});

describe('base URL (PLQ-646)', () => {
  it("follows PORT when HIVE_BASE_URL is unset, so devices call this server's /mcp/run", () => {
    expect(loadConfig({}).baseUrl).toBe('http://localhost:3560');
    expect(loadConfig({ PORT: '3571' }).baseUrl).toBe('http://localhost:3571');
    expect(loadConfig({ PORT: '3571', HIVE_BASE_URL: 'https://hive.example/' }).baseUrl).toBe('https://hive.example');
    expect(() => loadConfig({ HIVE_BASE_URL: '' })).toThrow(/HIVE_BASE_URL/);
  });
});

describe('support contact (PLQ-466)', () => {
  const env = { NODE_ENV: 'development', DATABASE_URL: '' };

  it('is empty when unset and keeps only the configured fields', () => {
    expect(loadConfig(env).support).toEqual({});
    expect(loadConfig({ ...env, HIVE_SUPPORT_EMAIL: ' pomoc@example.com ' }).support).toEqual({ email: 'pomoc@example.com' });
    expect(loadConfig({ ...env, HIVE_SUPPORT_URL: 'https://example.com/help', HIVE_SUPPORT_EMAIL: '' }).support).toEqual({ url: 'https://example.com/help' });
  });

  it('refuses a non-http(s) URL or a malformed e-mail at startup', () => {
    expect(() => loadConfig({ ...env, HIVE_SUPPORT_URL: 'javascript:alert(1)' })).toThrow(/HIVE_SUPPORT_URL/);
    expect(() => loadConfig({ ...env, HIVE_SUPPORT_URL: 'example.com' })).toThrow(/HIVE_SUPPORT_URL/);
    expect(() => loadConfig({ ...env, HIVE_SUPPORT_EMAIL: 'not-mail' })).toThrow(/HIVE_SUPPORT_EMAIL/);
  });
});

describe('module settings (PLQ-530, D94)', () => {
  const manifests = new Map<string, ModuleManifest>();
  const settingsOf = async (id: string, env: Record<string, string>) => {
    let manifest = manifests.get(id);
    if (!manifest) {
      const mod = (await import(pathToFileURL(join(SERVER_SRC, 'modules', id, 'index.ts')).href)) as { manifest?: unknown };
      manifest = readManifest(id, mod.manifest);
      manifests.set(id, manifest);
    }
    return parseModuleSettings(id, manifest.settings, loadConfig(env).moduleEnv) as Record<string, unknown>;
  };

  it('keeps the defaults of the former process.env reads', async () => {
    expect(loadConfig({}).removedServerRuntimeRequested).toBe(false);
    expect(loadConfig({}).moduleEnv).toEqual({});
    expect(await settingsOf('agents', {})).toMatchObject({
      limitPause: true,
      limitPauseSweep: true,
      limitPauseSweepMs: null,
    });
    expect(await settingsOf('automations', {})).toEqual({ background: true });
    expect(await settingsOf('team', {})).toEqual({ background: true });
    expect(await settingsOf('dashboard', {})).toEqual({ background: true });
    expect(await settingsOf('tasks', {})).toEqual({});
    expect(await settingsOf('integrations-linear', {})).toEqual({ linearScheduler: true });
    expect(await settingsOf('workflows', {})).toEqual({ gatePollMs: 60_000, pullRequestCheckMs: 600_000, deployCheckMs: 60_000 });
    expect(await settingsOf('runners', {})).toEqual({ resumeGraceMs: null, hostRunnerSecretHash: undefined });
    expect(await settingsOf('workspace-tools', {})).toEqual({ liveLeaseMs: null, orcaHandoffPollMs: null });
    expect(await settingsOf('chat', {})).toEqual({ batchMs: null, reminderTickMs: null, ttlSweepMs: null });
    expect(await settingsOf('a2a', {})).toEqual({ allowedPrivateHosts: [] });
    expect(await settingsOf('files', {})).toMatchObject({ limits: { maxBytes: 25 * 1024 * 1024, signedUrlTtlSeconds: 300 } });
    expect(await settingsOf('knowledge', {})).toMatchObject({ codeIndex: { enabled: true, maxFiles: 5000 }, embeddingsEnv: {} });
    expect(await settingsOf('canvas', {})).toEqual({});
  });

  it('parses the values like the modules did', async () => {
    expect(await settingsOf('team', { HIVE_TEAM_BACKGROUND: '0' })).toEqual({ background: false });
    expect(await settingsOf('automations', { HIVE_AUTOMATIONS_BACKGROUND: 'false' })).toEqual({ background: true });
    expect(await settingsOf('agents', { HIVE_LIMIT_PAUSE: '0', HIVE_LIMIT_PAUSE_SWEEP: '0', HIVE_LIMIT_PAUSE_SWEEP_MS: '150' })).toMatchObject({
      limitPause: false,
      limitPauseSweep: false,
      limitPauseSweepMs: 150,
    });
    expect(await settingsOf('agents', { HIVE_LIMIT_PAUSE_SWEEP_MS: '99' })).toMatchObject({ limitPauseSweepMs: null });
    expect(await settingsOf('workflows', { HIVE_WORKFLOW_GATE_POLL_MS: '1000' })).toEqual({ gatePollMs: 5_000, pullRequestCheckMs: 600_000, deployCheckMs: 60_000 });
    expect(await settingsOf('workflows', { HIVE_WORKFLOW_GATE_POLL_MS: '0' })).toEqual({ gatePollMs: 0, pullRequestCheckMs: 600_000, deployCheckMs: 60_000 });
    expect(await settingsOf('workflows', { HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS: '0' })).toEqual({ gatePollMs: 60_000, pullRequestCheckMs: 0, deployCheckMs: 60_000 });
    expect(await settingsOf('workflows', { HIVE_WORKFLOW_GATE_POLL_MS: 'x' })).toEqual({ gatePollMs: 0, pullRequestCheckMs: 600_000, deployCheckMs: 60_000 });
    expect(await settingsOf('runners', { HIVE_RUNNER_RESUME_GRACE_MS: '600' })).toMatchObject({ resumeGraceMs: 600 });
    expect(await settingsOf('workspace-tools', { HIVE_RUNNER_LIVE_LEASE_MS: '-1', HIVE_ORCA_HANDOFF_POLL_MS: '100' })).toEqual({ liveLeaseMs: null, orcaHandoffPollMs: 100 });
    expect(await settingsOf('chat', { HIVE_CHAT_REMINDER_TICK_MS: '1000', HIVE_CHAT_TTL_SWEEP_MS: '999' })).toMatchObject({ reminderTickMs: 1000, ttlSweepMs: null });
    expect(loadConfig({ HIVE_LEGACY_SERVER_RUNTIME: '1' }).removedServerRuntimeRequested).toBe(true);
    expect(loadConfig({ HIVE_LEGACY_SERVER_RUNTIME: '0' }).removedServerRuntimeRequested).toBe(false);
    expect(await settingsOf('a2a', { HIVE_A2A_ALLOWED_PRIVATE_HOSTS: ' 127.0.0.1, LocalHost ,' })).toEqual({ allowedPrivateHosts: ['127.0.0.1', 'localhost'] });
    expect(await settingsOf('knowledge', { HIVE_CODE_INDEX: 'off', HIVE_EMBEDDINGS: 'off', SESSION_SECRET: 'x'.repeat(40) })).toMatchObject({
      codeIndex: { enabled: false },
      embeddingsEnv: { HIVE_CODE_INDEX: 'off', HIVE_EMBEDDINGS: 'off' },
    });
  });

  it('keeps secrets out of moduleEnv and of every module', async () => {
    const env = { HIVE_CODE_INDEX: 'off', HIVE5_CORE_SOCKET: '/x.sock', HIVE_SETUP_TOKEN: '', SESSION_SECRET: 'x'.repeat(40), HIVE_GIT_TOKEN: 't', HIVE_ORG_NAME: 'Acme', PATH: '/bin' };
    expect(loadConfig(env).moduleEnv).toEqual({ HIVE_CODE_INDEX: 'off', HIVE5_CORE_SOCKET: '/x.sock' });
    expect(await settingsOf('runners', { HIVE_HOST_RUNNER_SECRET_HASH: 'ab' })).toMatchObject({ hostRunnerSecretHash: 'ab' });
  });

  it('refuses settings its module schema rejects, naming the module', () => {
    const schema = z.object({ HIVE_X_MS: z.string().regex(/^\d+$/) });
    expect(parseModuleSettings('x1', schema, { HIVE_X_MS: '12' })).toEqual({ HIVE_X_MS: '12' });
    expect(() => parseModuleSettings('x1', schema, { HIVE_X_MS: 'abc' })).toThrow(/module "x1": HIVE_X_MS/);
    expect(parseModuleSettings('x1', undefined, { HIVE_X_MS: 'abc' })).toEqual({});
  });
});

describe('startup guards (PLQ-869)', () => {
  const prod = { NODE_ENV: 'production', DATABASE_URL: 'postgres://hive:0123456789abcdef0123@db:5432/hive', SESSION_SECRET: prodSecret };
  const formerDevSecret = 'dev-insecure-session-secret-change-me';

  it('refuses dev login in production, on any address', () => {
    expect(() => loadRawConfig({ ...prod, HOST: '0.0.0.0', ALLOW_DEV_LOGIN: '1' })).toThrow(/ALLOW_DEV_LOGIN/);
    expect(() => loadRawConfig({ ...prod, HOST: '127.0.0.1', ALLOW_DEV_LOGIN: '1' })).toThrow(/ALLOW_DEV_LOGIN/);
  });

  it.each([{ HOST: '0.0.0.0' }, { HOST: '::' }, { HOST: '192.168.1.10' }, { HOST: '' }, { HOST: '127.0.0.1.example.com' }, { HIVE_BASE_URL: 'https://hive.example.com' }])(
    'refuses dev login when others can reach the server: %o',
    (env) => {
      expect(() => loadConfig({ ALLOW_DEV_LOGIN: '1', ...env })).toThrow(/ALLOW_DEV_LOGIN/);
      expect(() => loadConfig({ ALLOW_DEV_LOGIN: '1', NODE_ENV: 'development', ...env })).toThrow(/ALLOW_DEV_LOGIN/);
    },
  );

  it.each([{}, { HOST: 'localhost' }, { HOST: '::1' }, { HOST: '127.0.0.2' }, { HIVE_BASE_URL: 'http://[::1]:3560' }])('keeps dev login for local work: %o', (env) => {
    expect(loadConfig({ ALLOW_DEV_LOGIN: '1', ...env }).allowDevLogin).toBe(true);
  });

  it('starts the container configuration (production on 0.0.0.0 without dev login)', () => {
    expect(loadRawConfig({ ...prod, HOST: '0.0.0.0', ALLOW_DEV_LOGIN: '0', HIVE_BASE_URL: 'https://hive.example.com' })).toMatchObject({ allowDevLogin: false, isProd: true });
  });

  it('generates a random development secret once and keeps it private', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'hive-secret-')), 'data');
    const first = loadRawConfig({ HIVE_DATA_DIR: dir }).sessionSecret;
    const file = join(dir, 'dev-session-secret');
    expect(first).not.toBe(formerDevSecret);
    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(readFileSync(file, 'utf8')).toBe(first);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadRawConfig({ HIVE_DATA_DIR: dir, HOST: '0.0.0.0' }).sessionSecret).toBe(first);
    const other = mkdtempSync(join(tmpdir(), 'hive-secret-'));
    expect(loadRawConfig({ HIVE_DATA_DIR: other }).sessionSecret).not.toBe(first);
  });

  it('still requires a configured secret in production and writes no file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hive-secret-'));
    expect(() => loadRawConfig({ ...prod, SESSION_SECRET: '', HIVE_DATA_DIR: dir })).toThrow(/SESSION_SECRET is required/);
    expect(existsSync(join(dir, 'dev-session-secret'))).toBe(false);
  });

  it('refuses the former public development secret off this machine', () => {
    expect(() => loadRawConfig({ ...prod, SESSION_SECRET: formerDevSecret })).toThrow(/former built-in/);
    expect(() => loadRawConfig({ SESSION_SECRET: formerDevSecret, HOST: '0.0.0.0' })).toThrow(/former built-in/);
    expect(loadRawConfig({ SESSION_SECRET: formerDevSecret }).sessionSecret).toBe(formerDevSecret);
  });
});
