import './typescript-6.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import boundaries from './module-boundaries.mjs';
import noProcessEnv from './no-process-env.mjs';

const hive = { meta: { name: 'hive' }, rules: { ...boundaries.rules, 'no-process-env': noProcessEnv } };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WEB_SRC = path.join(ROOT, 'apps/web/src');
const SERVER_SRC = path.join(ROOT, 'apps/server/src');

const TS = ['**/*.ts', '**/*.tsx', '**/*.mts'];
const TESTS = ['**/*.test.ts', '**/*.test.tsx', '**/test/**/*.ts'];

const NODE_OR_SERVER = '^(?:node:|@fastify/|(?:fastify|postgres|pino|ws|sharp|@anthropic-ai/claude-agent-sdk|@huggingface/transformers|@hive/server|@hive/plugin-sdk/node)(?:/|$))';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/target/**',
      'apps/desktop/src-tauri/gen/**',
      'apps/desktop/src-tauri/binaries/**',
      'apps/web/src/platform/bindings.ts',
      'apps/landing/public/**',
      'apps/web/public/**',
      'plugins/*/[0-9]*/**',
      'catalog/**',
      'data/**',
    ],
  },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  {
    rules: {
      'no-useless-assignment': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: TS })),
  {
    files: TS,
    rules: {
      'no-undef': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
    },
  },
  {
    files: TESTS,
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['apps/landing/src/**/*.js', 'apps/web/public/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },

  {
    files: ['packages/contracts/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!zod(?:/|$)|\\.{1,2}/)',
              message: '@hive/contracts imports only zod and its own files; no Node, React, server or web code.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/contracts/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ regex: '^(?!zod(?:/|$)|vitest$|\\.{1,2}/)', message: '@hive/contracts tests import only zod, vitest and contracts files.' }] }],
    },
  },

  {
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: TESTS,
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ regex: NODE_OR_SERVER, message: 'The web UI runs in a browser/webview: no Node or server packages.' }] }],
    },
  },
  {
    files: ['apps/web/src/modules/**/*.{ts,tsx}'],
    plugins: { hive },
    rules: {
      'hive/module-boundaries': [
        'error',
        {
          srcRoot: WEB_SRC,
          aliases: { '@/': WEB_SRC },
          allow: ['shell', 'ui'],
          hint: 'Web modules import only @/shell, @/ui, @hive/contracts and their own files; export what they need from apps/web/src/shell.ts.',
        },
      ],
    },
  },
  {
    files: TESTS.map((t) => `apps/web/src/modules/${t}`),
    plugins: { hive },
    rules: {
      'hive/module-boundaries': ['error', { srcRoot: WEB_SRC, aliases: { '@/': WEB_SRC }, allowAnyOutsideModules: true, hint: 'Tests may reach shell internals, never another module.' }],
    },
  },

  {
    files: ['apps/server/**/*.ts', 'packages/plugin-sdk/**/*.ts', 'packages/hive5-core-client/**/*.ts', 'plugins/**/*.ts', 'scripts/**/*.ts', '*.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['apps/server/src/modules/**/*.ts'],
    plugins: { hive },
    rules: {
      'hive/module-boundaries': [
        'error',
        {
          srcRoot: SERVER_SRC,
          allow: ['sdk'],
          hint: 'Server modules talk to each other through ctx.services (HiveServices in @hive/contracts) and to the core through src/sdk.ts.',
        },
      ],
    },
  },
  {
    files: TESTS.map((t) => `apps/server/src/modules/${t}`),
    plugins: { hive },
    rules: {
      'hive/module-boundaries': [
        'error',
        { srcRoot: SERVER_SRC, allowAnyOutsideModules: true, hint: 'Tests may use the app and core (buildApp, config); shared fixtures belong in apps/server/test/.' },
      ],
    },
  },
  {
    files: ['apps/server/src/**/*.ts'],
    ignores: [...TESTS, 'apps/server/src/core/config.ts', 'apps/server/src/cli/hive.ts'],
    plugins: { hive },
    rules: {
      'hive/no-process-env': [
        'error',
        {
          hint: 'Add the setting to the schema in apps/server/src/core/config.ts and read ctx.config.modules (or ctx.config.moduleEnv for a module-owned parser). Spreading process.env into a child process env is allowed.',
        },
      ],
    },
  },
  {
    files: [...TESTS.map((t) => `apps/server/src/${t}`), 'apps/server/test/**/*.ts'],
    plugins: { hive },
    rules: {
      'hive/no-process-env': [
        'error',
        {
          mode: 'test',
          allowKeys: {
            HIVE_CODEX_BIN: 'read by the codex plugin (plugins/codex) inside the server process, not a server setting',
          },
          hint: 'Pass server settings through createTestApp({ env }) or loadConfig({...}).',
        },
      ],
    },
  },

  prettier,
);
