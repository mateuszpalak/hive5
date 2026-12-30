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
import sizeLimit from './size-limit.mjs';
import apiResponseSchema from './api-response-schema.mjs';
import serviceLayers from './service-layers.mjs';

const hive = {
  meta: { name: 'hive' },
  rules: { ...boundaries.rules, ...serviceLayers.rules, 'no-process-env': noProcessEnv, 'size-limit': sizeLimit, 'api-response-schema': apiResponseSchema },
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WEB_SRC = path.join(ROOT, 'apps/web/src');
const SERVER_SRC = path.join(ROOT, 'apps/server/src');

const TS = ['**/*.ts', '**/*.tsx', '**/*.mts'];
const TESTS = ['**/*.test.ts', '**/*.test.tsx', '**/test/**/*.ts'];

const MAX_FILE_LINES = 600;
const MAX_FUNCTION_LINES = 120;
const MAX_COMPONENT_LINES = 200;

const NO_UNKNOWN_DOUBLE_CAST = {
  selector: "TSAsExpression[expression.type='TSAsExpression'][expression.typeAnnotation.type='TSUnknownKeyword']",
  message: '`as unknown as` hides a type mismatch. Parse the value with a schema or fix the types (D92).',
};

const NO_ERROR_CAST = {
  selector:
    "TSAsExpression[typeAnnotation.typeName.name='Error'], TSAsExpression > TSUnionType.typeAnnotation > TSTypeReference[typeName.name='Error'], TSAsExpression[typeAnnotation.typeName.right.name='ErrnoException']",
  message: 'A thrown value is not always an Error. Use errorMessage(err) or toError(err) from @hive/contracts.',
};

const TYPE_AWARE_RULES = {
  '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-misused-promises': 'error',
};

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
    files: ['apps/landing/src/**/*.js', 'apps/web/public/**/*.js', 'crates/hive5-core/src/browser/*.js'],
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
    files: ['apps/server/src/modules/**/*.ts'],
    ignores: TESTS,
    plugins: { hive },
    rules: {
      'hive/service-layers': [
        'error',
        {
          modulesRoot: path.join(SERVER_SRC, 'modules'),
          layers: { apps: 0, chat: 1, agents: 2, tasks: 3, workflows: 4, automations: 5, 'integrations-linear': 6, 'integrations-github': 6, 'integrations-sentry': 6, 'workspace-tools': 6 },
          hint: 'Call a higher layer through its port in packages/contracts/src/services/ports.ts (D95).',
        },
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
          hint: 'Add a module setting to the settings schema in the module manifest (settings.ts) and read ctx.settings; a core setting goes into apps/server/src/core/config.ts. Spreading process.env into a child process env is allowed.',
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

  {
    files: ['**/*.ts', '**/*.mts'],
    ignores: TESTS,
    plugins: { hive },
    rules: {
      'hive/size-limit': ['error', { maxFileLines: MAX_FILE_LINES, maxFunctionLines: MAX_FUNCTION_LINES }],
      'no-restricted-syntax': ['error', NO_UNKNOWN_DOUBLE_CAST, NO_ERROR_CAST],
    },
  },
  {
    files: ['**/*.tsx'],
    ignores: TESTS,
    plugins: { hive },
    rules: {
      'hive/size-limit': ['error', { maxFileLines: MAX_FILE_LINES, maxFunctionLines: MAX_COMPONENT_LINES }],
      'no-restricted-syntax': ['error', NO_UNKNOWN_DOUBLE_CAST, NO_ERROR_CAST],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: TESTS,
    plugins: { hive },
    rules: { 'hive/api-response-schema': 'error' },
  },
  {
    files: ['apps/server/**/*.ts', 'packages/**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: ROOT } },
    rules: TYPE_AWARE_RULES,
  },
  {
    files: ['plugins/**/*.ts'],
    languageOptions: { parserOptions: { project: path.join(ROOT, 'tsconfig.plugins.json'), tsconfigRootDir: ROOT } },
    rules: TYPE_AWARE_RULES,
  },

  prettier,
);
