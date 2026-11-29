import { defineConfig } from 'vitest/config';

/**
 * One `npm test` for the whole monorepo:
 * - server: apps/server/**\/*.test.ts (real postgres, see apps/server/test/test-db.ts)
 * - web: apps/web/src/**\/*.test.{ts,tsx} (happy-dom)
 * - packages: packages/**, plugins/** and apps/landing/src unit tests
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'server',
          root: './apps/server',
          include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
          environment: 'node',
          globalSetup: ['./test/global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      './apps/web/vitest.config.ts',
      {
        test: {
          name: 'packages',
          include: ['packages/*/src/**/*.test.ts', 'plugins/**/*.test.ts', 'apps/landing/src/**/*.test.ts'],
          environment: 'node',
        },
      },
    ],
  },
});
