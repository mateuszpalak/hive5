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
  login(email: string, name?: string): Promise<AuthTokenResponse>;
  bearer(token: string): { authorization: string };
}

export interface TestAppOptions {
  modules?: string[];
  env?: Record<string, string>;
  google?: GoogleOAuth | null;
  modulesDir?: string;
  previewFeatures?: PreviewFeatureDescriptor[];
  log?: Logger;
}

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
