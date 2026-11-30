import { afterAll, describe, expect, it } from 'vitest';
import { matchesFilter, validateFilter } from './filter.ts';
import { checkPattern, hasNestedQuantifier, RegexSandbox } from './safe-regex.ts';

describe('checkPattern', () => {
  it('accepts ordinary patterns', () => {
    for (const p of ['^feat', 'deploy\\s+prod', '^(feat|fix):', '\\d{3}-\\d+', '[a-z]+@firma\\.pl$', '(?:abc)?x']) expect(checkPattern(p), p).toBeNull();
  });

  it('rejects catastrophic shapes, backreferences and huge patterns', () => {
    expect(hasNestedQuantifier('^(a+)+$')).toBe(true);
    expect(hasNestedQuantifier('(a|aa)*$')).toBe(true);
    expect(hasNestedQuantifier('((ab)*)+')).toBe(true);
    expect(hasNestedQuantifier('(\\d+)*x')).toBe(true);
    expect(hasNestedQuantifier('([a-z]+)*x')).toBe(true);
    expect(checkPattern('^(a+)+$')).toMatch(/Nested quantifiers/);
    expect(checkPattern('(a)\\1')).toMatch(/Back references/);
    expect(checkPattern('(?<=a)b')).toMatch(/Lookbehind/);
    expect(checkPattern('a'.repeat(400))).toMatch(/too long/);
    expect(checkPattern('([')).toMatch(/Invalid regular expression/);
  });

  it('is reported by validateFilter', () => {
    expect(validateFilter({ 'message.body': { $regex: '^(a+)+$' } })[0]).toMatch(/Nested quantifiers/);
  });
});

describe('RegexSandbox', () => {
  const sandbox = new RegexSandbox({ budgetMs: 150 });
  afterAll(() => sandbox.close());

  it('matches in a worker', () => {
    expect(sandbox.test('^proszę', 'Proszę o deploy')).toBe(true);
    expect(sandbox.test('^deploy', 'Proszę o deploy')).toBe(false);
  });

  it('times out on catastrophic backtracking without blocking the event loop for long', () => {
    // polynomial blow-up passes the static check (no groups) — the time budget protects the server
    const evil = new RegexSandbox({ budgetMs: 150 });
    let timedOut = '';
    evil.onTimeout = (p) => (timedOut = p);
    expect(evil.test('^x', 'x')).toBe(true); // warm up the worker
    const started = Date.now();
    expect(evil.test('.*.*.*.*.*.*.*.*x', 'a'.repeat(5000))).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(timedOut).toBe('.*.*.*.*.*.*.*.*x');
    // a fresh worker is started for the next test
    expect(evil.test('^ok', 'ok')).toBe(true);
    evil.close();
  });

  it('filters never run regexes on the main thread', () => {
    const started = Date.now();
    expect(matchesFilter({ 'message.body': { $regex: '^(a+)+$' } }, { message: { body: `${'a'.repeat(40)}!` } })).toBe(false);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
