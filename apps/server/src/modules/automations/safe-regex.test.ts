import { describe, expect, it } from 'vitest';
import { matchesFilter, validateFilter } from './filter.ts';
import { checkPattern, filterMatcher, hasNestedQuantifier } from './safe-regex.ts';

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

describe('filter patterns', () => {
  const orgId = '00000000-0000-4000-8000-000000000000';

  it('match in a worker, case-insensitively', async () => {
    const match = filterMatcher(orgId);
    expect(await match('^proszę', 'Proszę o deploy')).toBe('match');
    expect(await match('^deploy', 'Proszę o deploy')).toBe('no_match');
    expect(await match('^(a+)+$', 'aaa')).toBe('invalid');
  });

  it('one filter gets a limited total time, however many slow patterns it has', async () => {
    const slow = { 'message.body': { $regex: '.*.*.*.*.*.*.*.*x' } };
    const started = Date.now();
    expect(await matchesFilter({ $or: new Array(50).fill(slow) }, { message: { body: 'a'.repeat(5000) } }, filterMatcher(orgId))).toBe(false);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(await matchesFilter({ 'message.body': { $regex: '^a' } }, { message: { body: 'abc' } }, filterMatcher(orgId))).toBe(true);
  });
});
