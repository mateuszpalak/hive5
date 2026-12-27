import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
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
  guardedOutboundFetch?: boolean;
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
    ...opts.env,
  });
  const hive = await buildApp({
    config,
    log: opts.log ?? createLogger({ level: process.env['TEST_LOG_LEVEL'] ?? 'silent' }),
    ...(opts.modules || !opts.modulesDir ? { modules: opts.modules ?? [] } : {}),
    ...(opts.google !== undefined ? { google: opts.google } : {}),
    ...(opts.modulesDir ? { modulesDir: opts.modulesDir } : {}),
    ...(opts.guardedOutboundFetch ? {} : { outboundFetch: (input, init) => globalThis.fetch(input, init) }),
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

export interface WaitUntilOptions {
  timeoutMs?: number;
  intervalMs?: number;
  message?: string | (() => string);
}

export async function waitUntil<T>(cond: () => T | null | undefined | false | Promise<T | null | undefined | false>, opts: WaitUntilOptions = {}): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await cond();
    if (value) return value;
    if (performance.now() >= deadline) throw new Error(`waitUntil timed out after ${timeoutMs} ms${opts.message ? `: ${typeof opts.message === 'function' ? opts.message() : opts.message}` : ''}`);
    await delay(opts.intervalMs ?? 20);
  }
}

export interface Clock {
  now(): number;
  schedule(ms: number, fn: () => void): () => void;
}

export interface ScheduledTimer {
  readonly ms: number;
  readonly at: number;
  readonly fn: () => void;
  cleared: boolean;
}

export interface TestClock extends Clock {
  readonly timers: ScheduledTimer[];
  pending(): ScheduledTimer[];
  advance(ms: number): number;
  reset(): void;
}

export function createTestClock(): TestClock {
  let offset = 0;
  const timers: ScheduledTimer[] = [];
  const now = () => Date.now() + offset;
  const pending = () => timers.filter((x) => !x.cleared);
  return {
    timers,
    now,
    pending,
    schedule(ms, fn) {
      const timer: ScheduledTimer = { ms, at: now() + Math.max(0, ms), fn, cleared: false };
      timers.push(timer);
      return () => void (timer.cleared = true);
    },
    advance(ms) {
      offset += ms;
      const due = pending()
        .filter((x) => x.at <= now())
        .sort((a, b) => a.at - b.at);
      for (const timer of due) {
        timer.cleared = true;
        timer.fn();
      }
      return due.length;
    },
    reset() {
      offset = 0;
      timers.length = 0;
    },
  };
}

export function installClock(target: Clock, clock: Clock): () => void {
  const real = { now: target.now, schedule: target.schedule };
  target.now = () => clock.now();
  target.schedule = (ms, fn) => clock.schedule(ms, fn);
  return () => {
    target.now = real.now;
    target.schedule = real.schedule;
  };
}
