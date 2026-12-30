import { createHash } from 'node:crypto';
import { KEY_CHANGE_REASONS, ROUTINE_GROUPS, type DiffHunk, type DiffLine, type KeyChangeReason, type ResultFileDiff, type RoutineGroup } from '@hive/contracts';

const MAX_SHOWN_LINES = 60;

type WordRule = readonly [KeyChangeReason, RegExp];

const LINE_RULES: readonly WordRule[] = [
  ['money', /\b(payments?|invoices?|invoicing|refunds?|prices?|pricing|billing|payouts?|checkout|stripe|vat|discounts?|subscriptions? (plan|price)|charge (card|customer))\b/],
  [
    'sign_in',
    /\b(auth|authenticat(e|ed|es|ion)|log ?in|sign ?in|passwords?|passwd|oauth|jwt|sso|otp|mfa|totp|credentials?|cookies?|csrf|(access|refresh|bearer|session|id|api) (token|secret|key)s?|sessions? (cookie|secret))\b/,
  ],
  [
    'permissions',
    /\b(permissions?|authori[sz](e|ed|es|ation)|acl|rbac|privileges?|allow ?list|deny ?list|(is|require|assert|has|check) (org )?(admin|owner|role|access)|(org|user|member) role|chmod|chown|sudo)\b/,
  ],
  ['database', /\b(create|alter|drop|rename) (table|index|column|type|constraint|view|schema)\b|\badd (column|constraint)\b/],
  ['data_removal', /\b(delete from|truncate table|drop (table|column|schema|database)|delete (many|all)|destroy all|remove all|rm sync|rmdir|rmtree|unlink( sync)?|purge|rm (rf|fr|r|f))\b/],
];

const PATH_RULES: readonly WordRule[] = [
  ['money', /\b(payments?|invoices?|refunds?|pricing|billing|checkout|payouts?)\b/],
  ['sign_in', /\b(auth|authentication|log ?in|sign ?in|oauth|sso|passwords?)\b/],
  ['permissions', /\b(permissions?|authorization|acl|rbac|access control|code ?owners)\b/],
  ['database', /\b(migrations?|schema (prisma|sql)|db migrate)\b|\bsql$/],
];

const TEST_PATH = /(^|\/)(tests?|__tests__|spec|e2e|fixtures)\/|[._-](test|spec)\.[a-z]+$|_test\.(go|py|rb|exs)$|(^|\/)test_[^/]+\.py$/i;
const TEXT_PATH = /\.(md|mdx|txt|rst|adoc|po|pot|ftl)$|(^|\/)(locales?|i18n|translations|lang)\/|[._-]messages\.[a-z]+$|(^|\/)(messages|licen[cs]e|notice)(\.[a-z]+)?$/i;
const STYLE_PATH = /\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|ico|woff2?)$/i;
const GENERATED_PATH = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|cargo\.lock|poetry\.lock|go\.sum|composer\.lock|gemfile\.lock)$/i;
const CONFIGURATION_PATH = /\.(json|ya?ml|toml|ini|cfg|conf|lock)$|(^|\/)(dockerfile|makefile|\.[^/]+)$/i;

const SKIPPED_TEST =
  /\b(describe|it|test|context)\.(skip|only|todo|fixme)\b|\b(xit|xtest|xdescribe|fit|fdescribe)\s*\(|@(pytest\.mark\.(skip|xfail)|unittest\.skip|Disabled|Ignore)\b|#\[ignore|\bt\.Skip\(/;
const ASSERTION = /\b(expect|assert\w*|should|verify)\b\s*[.(!]|\bassert\s|\bassert\w*!/;
const ONLY_AN_IMPORT = /^\s*(import\b|export\b.*\bfrom\b|from\s+\S+\s+import\b|use\s+[\w:]+|#include\b|@import\b)/;
const COMMENT = /^\s*(\/\/|\/\*|\*)/;
const ARIA_ROLE = /\brole=(["'][^"']*["']|\{[^}]*\})|\b(get|find|query)(All)?ByRole\b/g;

export function plainWords(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
}

export function routineGroup(path: string): RoutineGroup {
  if (TEST_PATH.test(path)) return 'tests';
  if (TEXT_PATH.test(path)) return 'texts';
  if (STYLE_PATH.test(path)) return 'styles';
  if (GENERATED_PATH.test(path) || CONFIGURATION_PATH.test(path)) return 'configuration';
  return 'code';
}

export const isDatabasePath = (path: string): boolean => PATH_RULES.some(([reason, rule]) => reason === 'database' && rule.test(plainWords(path)));

export const isNoisePath = (path: string): boolean => GENERATED_PATH.test(path) || STYLE_PATH.test(path);

const changedLines = (hunk: DiffHunk): DiffLine[] => hunk.lines.filter((l) => l.kind !== 'context');

function reasonsOfLine(line: DiffLine): KeyChangeReason[] {
  if (ONLY_AN_IMPORT.test(line.text) || COMMENT.test(line.text)) return [];
  const words = plainWords(line.text.replace(ARIA_ROLE, ' '));
  return LINE_RULES.filter(([, rule]) => rule.test(words)).map(([reason]) => reason);
}

function weakensTests(file: ResultFileDiff): boolean {
  if (file.change === 'deleted') return true;
  const lines = file.hunks.flatMap(changedLines);
  const count = (kind: DiffLine['kind'], what: RegExp) => lines.filter((l) => l.kind === kind && what.test(l.text)).length;
  return count('add', SKIPPED_TEST) > count('del', SKIPPED_TEST) || count('del', ASSERTION) > count('add', ASSERTION);
}

const isTestLine = (line: DiffLine): boolean => SKIPPED_TEST.test(line.text) || (line.kind === 'del' && ASSERTION.test(line.text));

interface Match {
  reasons: Set<KeyChangeReason>;
  hunks: DiffHunk[];
}

function matchTest(file: ResultFileDiff): Match | null {
  if (!weakensTests(file)) return null;
  const hunks = file.hunks.filter((h) => changedLines(h).some(isTestLine));
  return { reasons: new Set(['weaker_tests']), hunks: hunks.length ? hunks : file.hunks };
}

function matchCode(file: ResultFileDiff): Match | null {
  const reasons = new Set<KeyChangeReason>();
  const path = plainWords(file.path);
  for (const [reason, rule] of PATH_RULES) if (rule.test(path)) reasons.add(reason);
  const wholeFile = reasons.size > 0;
  const hunks = file.hunks.filter((hunk) => {
    const found = changedLines(hunk).flatMap(reasonsOfLine);
    for (const reason of found) reasons.add(reason);
    return found.length > 0;
  });
  return reasons.size ? { reasons, hunks: wholeFile ? file.hunks : hunks } : null;
}

function matchFile(file: ResultFileDiff): Match | null {
  const group = routineGroup(file.path);
  if (GENERATED_PATH.test(file.path)) return null;
  if (file.tooLarge && group !== 'styles') return { reasons: new Set(['unreadable']), hunks: [] };
  if (group === 'tests') return matchTest(file);
  return group === 'texts' || group === 'styles' ? null : matchCode(file);
}

function firstLines(hunks: readonly DiffHunk[]): DiffHunk[] {
  const shown: DiffHunk[] = [];
  let left = MAX_SHOWN_LINES;
  for (const hunk of hunks) {
    if (left <= 0) break;
    shown.push(hunk.lines.length <= left ? hunk : { ...hunk, lines: hunk.lines.slice(0, left) });
    left -= hunk.lines.length;
  }
  return shown;
}

function changeId(file: ResultFileDiff, versionCommit: string): string {
  const hash = createHash('sha256').update(JSON.stringify([file.path, file.oldPath, file.change]));
  if (file.tooLarge) hash.update(versionCommit);
  for (const hunk of file.hunks) for (const line of changedLines(hunk)) hash.update(`\n${line.kind} ${line.text}`);
  return hash.digest('hex').slice(0, 24);
}

export const findingChangeId = (file: ResultFileDiff): string => changeId(file, '');

export interface FoundKeyChange {
  id: string;
  reasons: KeyChangeReason[];
  file: ResultFileDiff;
  hiddenLines: number;
}

const lineCount = (hunks: readonly DiffHunk[]) => hunks.reduce((n, h) => n + changedLines(h).length, 0);

export function findKeyChanges(files: readonly ResultFileDiff[], versionCommit: string): FoundKeyChange[] {
  const found = files.flatMap((file) => {
    const match = matchFile(file);
    if (!match) return [];
    const hunks = firstLines(match.hunks);
    const reasons = KEY_CHANGE_REASONS.filter((r) => match.reasons.has(r));
    return [{ id: changeId(file, versionCommit), reasons, file: { ...file, hunks }, hiddenLines: Math.max(0, lineCount(file.hunks) - lineCount(hunks)) }];
  });
  const rank = (c: FoundKeyChange) => KEY_CHANGE_REASONS.indexOf(c.reasons[0]!);
  return found.sort((a, b) => rank(a) - rank(b) || a.file.path.localeCompare(b.file.path));
}

export function routineFiles(files: readonly ResultFileDiff[], key: readonly FoundKeyChange[]): { group: RoutineGroup; paths: string[] }[] {
  const keyPaths = new Set(key.map((k) => k.file.path));
  const rest = files.map((f) => f.path).filter((path) => !keyPaths.has(path));
  return ROUTINE_GROUPS.map((group) => ({ group, paths: rest.filter((path) => routineGroup(path) === group) })).filter((g) => g.paths.length > 0);
}
