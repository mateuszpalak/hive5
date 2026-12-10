import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

interface SizeEntry {
  lines?: number;
  functions?: Record<string, number>;
}

type SizeBaseline = Record<string, SizeEntry>;

interface SizeRecord {
  file: string;
  lines: number | null;
  functions: Record<string, number>;
}

interface LintMessage {
  ruleId: string | null;
  message: string;
}

interface LintResult {
  messages: LintMessage[];
}

const ROOT = path.resolve(import.meta.dirname, '..');
const SIZE_BASELINE = path.join(ROOT, 'tools/eslint-config/size-baseline.json');
const SUPPRESSIONS = path.join(ROOT, 'eslint-suppressions.json');
const ESLINT = path.join(ROOT, 'node_modules/.bin/eslint');
const RECORD_ENV = 'HIVE_LINT_SIZE_RECORD';
const RECORD_PREFIX = 'size-record:';
const RATCHET_RULES = [
  'no-restricted-syntax',
  'hive/api-response-schema',
  '@typescript-eslint/switch-exhaustiveness-check',
  '@typescript-eslint/no-floating-promises',
  '@typescript-eslint/no-misused-promises',
];

const USAGE = `usage: node scripts/lint-baseline.ts [--check | --update | --reset]
  --check   every baseline entry names an existing file (part of npm run lint)
  --update  lower the baselines to the current sizes and counts, drop fixed entries; never raises one
  --reset   rewrite both baselines from the current code (owner decision only, D92)`;

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function sortedKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

function normalizeSuppressions(): void {
  const entries = Object.entries(readJson<Record<string, unknown>>(SUPPRESSIONS)).filter(([file]) => existsSync(path.join(ROOT, file)));
  writeJson(SUPPRESSIONS, sortedKeys(Object.fromEntries(entries)));
}

function check(): number {
  const size = readJson<SizeBaseline>(SIZE_BASELINE);
  const suppressions = readJson<Record<string, unknown>>(SUPPRESSIONS);
  const missing = [...Object.keys(size), ...Object.keys(suppressions)].filter((file) => !existsSync(path.join(ROOT, file)));
  if (missing.length === 0) return 0;
  console.error('Lint baselines name files that no longer exist. Run `npm run lint:baseline` to drop them:');
  for (const file of [...new Set(missing)]) console.error(`  ${file}`);
  return 1;
}

function lintAndRecord(extraArgs: string[]): Map<string, SizeRecord> {
  const dir = mkdtempSync(path.join(tmpdir(), 'hive-lint-baseline-'));
  const output = path.join(dir, 'lint.json');
  try {
    try {
      execFileSync(ESLINT, ['.', '--format', 'json', '--output-file', output, ...extraArgs], {
        cwd: ROOT,
        env: { ...process.env, [RECORD_ENV]: '1' },
        stdio: ['ignore', 'inherit', 'inherit'],
      });
    } catch {}
    if (!existsSync(output)) throw new Error('ESLint wrote no report; run `npm run lint` to see why.');
    const records = new Map<string, SizeRecord>();
    for (const result of readJson<LintResult[]>(output)) {
      for (const message of result.messages) {
        if (message.ruleId !== 'hive/size-limit' || !message.message.startsWith(RECORD_PREFIX)) continue;
        const record = JSON.parse(message.message.slice(RECORD_PREFIX.length)) as SizeRecord;
        records.set(record.file, record);
      }
    }
    return records;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function toEntry(record: SizeRecord): SizeEntry {
  const entry: SizeEntry = {};
  if (record.lines !== null) entry.lines = record.lines;
  if (Object.keys(record.functions).length > 0) entry.functions = sortedKeys(record.functions);
  return entry;
}

function lowered(previous: SizeEntry, record: SizeRecord | undefined): SizeEntry | null {
  const entry: SizeEntry = {};
  if (previous.lines !== undefined && record?.lines != null) entry.lines = Math.min(previous.lines, record.lines);
  const functions: Record<string, number> = {};
  for (const [name, allowed] of Object.entries(previous.functions ?? {})) {
    const current = record?.functions[name];
    if (current !== undefined) functions[name] = Math.min(allowed, current);
  }
  if (Object.keys(functions).length > 0) entry.functions = sortedKeys(functions);
  return entry.lines === undefined && entry.functions === undefined ? null : entry;
}

function update(): number {
  const previous = readJson<SizeBaseline>(SIZE_BASELINE);
  const records = lintAndRecord(['--prune-suppressions']);
  normalizeSuppressions();
  const next: SizeBaseline = {};
  for (const [file, entry] of Object.entries(previous)) {
    const kept = lowered(entry, records.get(file));
    if (kept) next[file] = kept;
  }
  writeJson(SIZE_BASELINE, sortedKeys(next));
  console.log(`size baseline: ${Object.keys(previous).length} -> ${Object.keys(next).length} files; suppressions pruned`);
  return 0;
}

function reset(): number {
  writeJson(SUPPRESSIONS, {});
  const records = lintAndRecord(RATCHET_RULES.flatMap((rule) => ['--suppress-rule', rule]));
  normalizeSuppressions();
  const next: SizeBaseline = {};
  for (const [file, record] of records) next[file] = toEntry(record);
  writeJson(SIZE_BASELINE, sortedKeys(next));
  console.log(`size baseline: ${Object.keys(next).length} files; suppressions rewritten for ${RATCHET_RULES.join(', ')}`);
  return 0;
}

const mode = process.argv[2] ?? '--check';
const modes: Record<string, () => number> = { '--check': check, '--update': update, '--reset': reset };
const run = modes[mode];
if (!run) {
  console.error(USAGE);
  process.exit(2);
}
process.exit(run());
