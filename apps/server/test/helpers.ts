import { rm } from 'node:fs/promises';
import { inject } from 'vitest';
import type { AuthTokenResponse, PreviewFeatureDescriptor } from '@hive/contracts';
import { buildApp, type HiveApp } from '../src/app.ts';
import { loadConfig, type HiveConfig } from '../src/core/config.ts';
import type { GoogleOAuth } from '../src/core/auth/google.ts';
import { createLogger, type Logger } from '../src/core/logger.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

export interface TestApp extends HiveApp {
  config: HiveConfig;
  /** dev-login a user and return the bearer token + user */
  login(email: string, name?: string): Promise<AuthTokenResponse>;
  /** Authorization header for a token */
  bearer(token: string): { authorization: string };
}

export interface TestAppOptions {
  /** modules to load (default none; pass e.g. ['chat'] to test a module) */
  modules?: string[];
  env?: Record<string, string>;
  google?: GoogleOAuth | null;
  /** alternative modules directory (tests of the module loader) */
  modulesDir?: string;
  /** preview feature descriptors (default: preview-features.json) */
  previewFeatures?: PreviewFeatureDescriptor[];
  /** logger to use instead of the silent one (tests that read the startup log) */
  log?: Logger;
}

/**
 * Build a full Hive5 app on a fresh, migrated database (cloned from the run template).
 *
 *   let t: TestApp;
 *   beforeAll(async () => { t = await createTestApp({ modules: ['chat'] }); });
 *   afterAll(() => t.close());
 *
 *   const { token } = await t.login('ala@example.com');
 *   const res = await t.app.inject({ method: 'GET', url: '/api/chat/channels', headers: t.bearer(token) });
 */
export async function createTestApp(opts: TestAppOptions = {}): Promise<TestApp> {
  const databaseUrl = await createTestDatabase(inject('hiveTemplateDbUrl'));
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    ALLOW_DEV_LOGIN: '1',
    SESSION_SECRET: 'test-secret-test-secret-test-secret-123',
    HIVE_BASE_URL: 'http://localhost:3560',
    HIVE_DATA_DIR: `data/test/${databaseName(databaseUrl)}`,
    HIVE_WEB_DIST: 'does-not-exist',
    LOG_LEVEL: 'silent',
    // D60 (PLQ-573): most server tests run agents on the server's in-process runtime, i.e. in the
    // transitional server mode (h2, off by default in production). Tests of the device-only
    // behaviour pass HIVE_LEGACY_SERVER_RUNTIME: '0'; `npm run smoke` covers the default (off) end
    // to end (PLQ-578). Moving the rest to fake devices is due when the transitional mode is removed.
    HIVE_LEGACY_SERVER_RUNTIME: '1',
    ...opts.env,
  });
  const hive = await buildApp({
    config,
    log: opts.log ?? createLogger({ level: process.env['TEST_LOG_LEVEL'] ?? 'silent' }),
    ...(opts.modules || !opts.modulesDir ? { modules: opts.modules ?? [] } : {}),
    ...(opts.google !== undefined ? { google: opts.google } : {}),
    ...(opts.modulesDir ? { modulesDir: opts.modulesDir } : {}),
    ...(opts.previewFeatures ? { previewFeatures: opts.previewFeatures } : {}),
  });
  const close = hive.close;
  return {
    ...hive,
    config,
    async close() {
      await close();
      await dropDatabase(databaseUrl);
      await rm(config.dataDir, { recursive: true, force: true });
    },
    async login(email, name) {
      const res = await hive.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email, name, client: 'desktop' } });
      if (res.statusCode !== 200) throw new Error(`dev-login failed: ${res.statusCode} ${res.body}`);
      return res.json() as AuthTokenResponse;
    },
    bearer: (token) => ({ authorization: `Bearer ${token}` }),
  };
}

function databaseName(url: string): string {
  return new URL(url).pathname.slice(1);
}
