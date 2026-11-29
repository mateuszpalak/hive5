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
    expect(() => resolveDatabaseUrl({ ...base, NODE_ENV: 'production' })).toThrow(/wymagany/);
  });

  it('refuses the default or a short password in production', () => {
    expect(() => resolveDatabaseUrl({ ...base, NODE_ENV: 'production', DATABASE_URL: 'postgres://hive:hive@db:5432/hive' })).toThrow(/domyślne/);
    expect(() => resolveDatabaseUrl({ ...base, NODE_ENV: 'production', DATABASE_URL: 'postgres://hive@db:5432/hive' })).toThrow(/domyślne/);
    expect(resolveDatabaseUrl({ ...base, NODE_ENV: 'production', DATABASE_URL: 'postgres://hive:0123456789abcdef0123@db:5432/hive' })).toContain('@db:5432');
  });

  it('assembles the URL from HIVE_DATABASE_HOST and a password from the secrets file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hive-cfg-'));
    const file = join(dir, 'secrets.env');
    // the file's DATABASE_URL points at the host port — it must be ignored with HIVE_DATABASE_HOST
    writeFileSync(file, `POSTGRES_PASSWORD=0123456789abcdef0123\nDATABASE_URL=postgres://hive:old@127.0.0.1:5442/hive\nSESSION_SECRET=${prodSecret}\n`);
    const config = loadConfig({ NODE_ENV: 'production', HIVE_SECRETS_FILE: file, HIVE_DATABASE_HOST: 'hive-postgres:5432', DATABASE_URL: '' });
    expect(config.databaseUrl).toBe('postgres://hive:0123456789abcdef0123@hive-postgres:5432/hive');
    expect(() => loadConfig({ NODE_ENV: 'production', SESSION_SECRET: prodSecret, HIVE_DATABASE_HOST: 'hive-postgres:5432' })).toThrow(/POSTGRES_PASSWORD/);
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
    expect(() => loadConfig({ ...env, HIVE_SUPPORT_EMAIL: 'nie-mail' })).toThrow(/HIVE_SUPPORT_EMAIL/);
  });
});
