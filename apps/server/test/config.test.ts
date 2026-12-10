import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, resolveDatabaseUrl } from '../src/core/config.ts';

const base = { NODE_ENV: 'development', DATABASE_URL: '', HIVE_DATABASE_HOST: '', POSTGRES_USER: 'hive', POSTGRES_PASSWORD: '', POSTGRES_DB: 'hive' };
const prodSecret = 'x'.repeat(40);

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
    // the file's DATABASE_URL points at the host port; it must be ignored with HIVE_DATABASE_HOST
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

describe('module settings (PLQ-530)', () => {
  it('keeps the defaults of the former process.env reads', () => {
    const { modules, moduleEnv } = loadConfig({});
    expect(modules).toEqual({
      agentRuntime: 'auto',
      legacyServerRuntime: false,
      limitPause: true,
      limitPauseSweep: true,
      limitPauseSweepMs: null,
      automationsBackground: true,
      teamBackground: true,
      dashboardBackground: true,
      tasksLinearScheduler: true,
      workflowGatePollMs: 60_000,
      runnerResumeGraceMs: null,
      runnerLiveLeaseMs: null,
      orcaHandoffPollMs: null,
      chatBatchMs: null,
      chatReminderTickMs: null,
      chatTtlSweepMs: null,
      a2aAllowedPrivateHosts: [],
    });
    expect(moduleEnv).toEqual({});
  });

  it('parses the values like the modules did', () => {
    const m = (env: Record<string, string>) => loadConfig(env).modules;
    // switches turn off only on exactly '0'
    expect(m({ HIVE_TEAM_BACKGROUND: '0', HIVE_AUTOMATIONS_BACKGROUND: 'false', HIVE_LIMIT_PAUSE: '0', HIVE_LIMIT_PAUSE_SWEEP: '0' })).toMatchObject({
      teamBackground: false,
      automationsBackground: true,
      limitPause: false,
      limitPauseSweep: false,
    });
    expect(m({ HIVE_LIMIT_PAUSE_SWEEP_MS: '150' }).limitPauseSweepMs).toBe(150);
    expect(m({ HIVE_LIMIT_PAUSE_SWEEP_MS: '99' }).limitPauseSweepMs).toBeNull();
    expect(m({ HIVE_WORKFLOW_GATE_POLL_MS: '1000' }).workflowGatePollMs).toBe(5_000);
    expect(m({ HIVE_WORKFLOW_GATE_POLL_MS: '0' }).workflowGatePollMs).toBe(0);
    expect(m({ HIVE_WORKFLOW_GATE_POLL_MS: 'x' }).workflowGatePollMs).toBe(0);
    expect(m({ HIVE_RUNNER_RESUME_GRACE_MS: '600', HIVE_RUNNER_LIVE_LEASE_MS: '-1' })).toMatchObject({ runnerResumeGraceMs: 600, runnerLiveLeaseMs: null });
    expect(m({ HIVE_CHAT_REMINDER_TICK_MS: '1000', HIVE_CHAT_TTL_SWEEP_MS: '999' })).toMatchObject({ chatReminderTickMs: 1000, chatTtlSweepMs: null });
    expect(m({ HIVE_LEGACY_SERVER_RUNTIME: '1' }).legacyServerRuntime).toBe(true);
    expect(m({ HIVE_LEGACY_SERVER_RUNTIME: 'true' }).legacyServerRuntime).toBe(false);
    expect(m({ HIVE_A2A_ALLOWED_PRIVATE_HOSTS: ' 127.0.0.1, LocalHost ,' }).a2aAllowedPrivateHosts).toEqual(['127.0.0.1', 'localhost']);
  });

  it('copies only the declared keys into moduleEnv (never secrets)', () => {
    const { moduleEnv } = loadConfig({ HIVE_CODE_INDEX: 'off', HIVE5_CORE_SOCKET: '/x.sock', HIVE_SETUP_TOKEN: '', SESSION_SECRET: 'x'.repeat(40) });
    expect(moduleEnv).toEqual({ HIVE_CODE_INDEX: 'off', HIVE5_CORE_SOCKET: '/x.sock' });
  });
});
