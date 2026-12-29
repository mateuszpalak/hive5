import { describe, expect, it } from 'vitest';
import type { DiffLine, ResultFileDiff } from '@hive/contracts';
import { findKeyChanges, routineFiles, routineGroup } from '../review-rules.ts';

function file(path: string, changes: string[], over: Partial<ResultFileDiff> = {}): ResultFileDiff {
  const lines = changes.map((text, i): DiffLine => {
    const kind = text.startsWith('+') ? 'add' : text.startsWith('-') ? 'del' : 'context';
    return { kind, oldNo: kind === 'add' ? null : i + 1, newNo: kind === 'del' ? null : i + 1, text: text.slice(1) };
  });
  return { path, oldPath: null, change: 'modified', additions: 1, deletions: 0, binary: false, tooLarge: false, hunks: [{ header: '', oldStart: 1, newStart: 1, lines }], ...over };
}
const reasons = (...files: ResultFileDiff[]) => findKeyChanges(files, 'commit').map((k) => k.reasons);

describe('key changes by fixed rules (PLQ-977)', () => {
  it.each([
    ['money', 'src/order.ts', '+  if (amount <= 500) return sendRefund(order);'],
    ['money', 'src/billing/total.ts', '+  return 1;'],
    ['sign_in', 'src/user.ts', '-  await verifyPassword(user);'],
    ['permissions', 'src/routes.ts', "-  preHandler: requireOrgRole('admin'),"],
    ['database', 'src/modules/x/migrations/225_x.sql', '+SELECT 1;'],
    ['database', 'src/setup.ts', '+  await db`ALTER TABLE users ADD COLUMN age int`;'],
    ['data_removal', 'src/clean.ts', '+  await db`DELETE FROM notes WHERE old`;'],
    ['data_removal', 'scripts/clean.sh', '+rm -rf "$DIR"'],
  ])('finds %s in %s', (reason, path, line) => {
    expect(reasons(file(path, [line]))).toEqual([[reason]]);
  });

  it.each([
    ['an ARIA role', 'src/Row.tsx', '+<div role="button" className="truncate">'],
    ['an import', 'src/Row.tsx', "+import { Payment } from './payment';"],
    ['a comment', 'src/Row.tsx', '+// the payment comes later'],
    ['documentation', 'docs/payments.md', '+How a refund works'],
    ['a translation', 'src/pay.messages.ts', "+  refund: 'Refund',"],
    ['a lock file', 'package-lock.json', '+"oauth": "1.0.0"'],
    ['an unchanged line', 'src/a.ts', ' const refund = 1;'],
    ['a word inside another word', 'src/a.ts', '+const author = coauthors[0];'],
    ['a new test about money', 'src/pay.test.ts', '+  expect(refund(1)).toBe(1);'],
  ])('leaves out %s', (_name, path, line) => {
    expect(reasons(file(path, [line]))).toEqual([]);
  });

  it('finds weaker tests: skipped, deleted, or with fewer checks', () => {
    const test = 'src/pay.test.ts';
    expect(reasons(file(test, ["-it('pays once', () => {", "+it.skip('pays once', () => {"]))).toEqual([['weaker_tests']]);
    expect(reasons(file(test, ['-  expect(paid).toBe(1);']))).toEqual([['weaker_tests']]);
    expect(reasons(file(test, ['-  expect(a).toBe(1);'], { change: 'deleted' }))).toEqual([['weaker_tests']]);
    expect(reasons(file(test, ['-  expect(paid).toBe(1);', '+  expect(paid).toBe(2);']))).toEqual([]);
  });

  it('never hides a file it could not read', () => {
    expect(reasons(file('src/huge.ts', [], { tooLarge: true, hunks: [] }))).toEqual([['unreadable']]);
  });

  it('shows only the lines that matter and says how many are left out', () => {
    const matters = file('src/a.ts', ['+refund();']).hunks[0]!;
    const other = file('src/a.ts', ['+hello();', '+world();']).hunks[0]!;
    const [found] = findKeyChanges([file('src/a.ts', [], { hunks: [other, matters] })], 'commit');
    expect(found!.file.hunks).toEqual([matters]);
    expect(found!.hiddenLines).toBe(2);
  });

  it('keeps the id while the change is the same and gives a new one when any changed line differs', () => {
    const id = (...changes: string[]) => findKeyChanges([file('src/a.ts', changes)], 'commit')[0]!.id;
    expect(id('+refund(1);')).toBe(id(' moved', '+refund(1);'));
    expect(id('+refund(1);')).not.toBe(id('+refund(2);'));
    expect(id('+refund(1);')).not.toBe(id('+refund(1);', '+other();'));
  });

  it('groups the rest, so every file is either key or routine', () => {
    const files = [file('src/pay/refund.ts', ['+refund();']), file('src/a.ts', ['+a();']), file('src/a.test.ts', ['+a();']), file('README.md', ['+a']), file('a.css', ['+a'])];
    const key = findKeyChanges(files, 'commit');
    expect(routineFiles(files, key)).toEqual([
      { group: 'code', paths: ['src/a.ts'] },
      { group: 'tests', paths: ['src/a.test.ts'] },
      { group: 'texts', paths: ['README.md'] },
      { group: 'styles', paths: ['a.css'] },
    ]);
    expect(routineGroup('.github/workflows/ci.yml')).toBe('configuration');
  });
});
