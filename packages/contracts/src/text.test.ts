import { describe, expect, it } from 'vitest';
import { clipText } from './text.ts';

const plain = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const collapsed = (s: string, max: number) => {
  const one = s.replace(/\s+/g, ' ');
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
const flat = (text: string, max: number) => {
  const f = text.replace(/\s+/g, ' ').trim();
  return f.length > max ? `${f.slice(0, max - 1)}…` : f;
};
const after = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const excerpt = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

const corpus = [
  '',
  'a',
  'short',
  'exactly ten',
  'a sentence that is a little longer than the limit',
  '  leading and trailing  ',
  'line one\nline two\n\n\tline three',
  'word     word     word     word',
  'ends with space at cut       here and more',
  'zażółć gęślą jaźń, więcej tekstu',
  'x'.repeat(500),
];
const limits = [1, 2, 5, 10, 11, 12, 20, 40, 120, 499, 500, 501];

describe('clipText keeps the behaviour of the copies it replaces', () => {
  for (const text of corpus) {
    for (const max of limits) {
      it(`${JSON.stringify(text.slice(0, 20))} at ${max}`, () => {
        expect(clipText(text, max)).toBe(plain(text, max));
        expect(clipText(text, max, { collapseWhitespace: true })).toBe(collapsed(text, max));
        expect(clipText(text, max, { collapseWhitespace: true, trim: true })).toBe(flat(text, max));
        expect(clipText(text, max, { ellipsisAfterMax: true })).toBe(after(text, max));
        expect(clipText(text, max, { trimEndBeforeEllipsis: true })).toBe(excerpt(text, max));
      });
    }
  }
});

describe('clipText', () => {
  it('returns text within the limit unchanged', () => {
    expect(clipText('hello', 5)).toBe('hello');
  });

  it('keeps the result within the limit by default', () => {
    expect(clipText('hello world', 6)).toBe('hello…');
  });

  it('can keep max characters and add the ellipsis after them', () => {
    expect(clipText('hello world', 5, { ellipsisAfterMax: true })).toBe('hello…');
  });

  it('collapses and trims whitespace before measuring', () => {
    expect(clipText('  a\n\n b  ', 3, { collapseWhitespace: true, trim: true })).toBe('a b');
  });

  it('drops trailing spaces before the ellipsis on request', () => {
    expect(clipText('hello   world', 9, { trimEndBeforeEllipsis: true })).toBe('hello…');
  });

  it('never cuts a surrogate pair in half', () => {
    expect(clipText('ab😀cd', 4)).toBe('ab…');
    expect(clipText('ab😀cd', 5)).toBe('ab😀…');
    expect(clipText('ab😀cd', 3, { ellipsisAfterMax: true })).toBe('ab…');
  });
});
