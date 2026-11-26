import { describe, expect, it } from 'vitest';
import { collapseDiff, diffLines, diffStats, highlightSegments, parseTags } from './diff';
import { timeAgo } from './labels';

describe('diffLines', () => {
  it('detects additions, deletions and unchanged lines', () => {
    const d = diffLines('a\nb\nc', 'a\nB\nc\nd');
    expect(d.map((l) => `${l.kind}:${l.text}`)).toEqual(['same:a', 'del:b', 'add:B', 'same:c', 'add:d']);
    expect(diffStats(d)).toEqual({ added: 2, removed: 1 });
    expect(d.find((l) => l.text === 'c')).toMatchObject({ oldNo: 3, newNo: 3 });
    expect(d.find((l) => l.text === 'd')).toMatchObject({ oldNo: null, newNo: 4 });
  });

  it('handles empty sides', () => {
    expect(diffLines('', 'x\ny').map((l) => l.kind)).toEqual(['add', 'add']);
    expect(diffLines('x', '').map((l) => l.kind)).toEqual(['del']);
    expect(diffLines('same', 'same')).toEqual([{ kind: 'same', text: 'same', oldNo: 1, newNo: 1 }]);
  });

  it('keeps line numbers in the common suffix', () => {
    const d = diffLines('x\nend', 'new\nx\nend');
    expect(d.at(-1)).toEqual({ kind: 'same', text: 'end', oldNo: 2, newNo: 3 });
  });
});

describe('collapseDiff', () => {
  it('collapses long unchanged runs', () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
    const after = before.replace('l10', 'changed');
    const blocks = collapseDiff(diffLines(before, after), 2);
    expect(blocks.map((b) => b.kind)).toEqual(['skip', 'lines', 'skip']);
    expect(blocks[0]).toMatchObject({ kind: 'skip', count: 8 });
    const visible = blocks[1]!.lines.map((l) => l.text);
    expect(visible).toEqual(['l8', 'l9', 'l10', 'changed', 'l11', 'l12']);
  });
});

describe('helpers', () => {
  it('highlightSegments', () => {
    expect(highlightSegments('a **b** c')).toEqual([
      { text: 'a ', hit: false },
      { text: 'b', hit: true },
      { text: ' c', hit: false },
    ]);
  });
  it('parseTags', () => {
    expect(parseTags('#Backend, api , backend\nZażółć gęślą')).toEqual(['backend', 'api', 'zażółć-gęślą']);
  });
  it('timeAgo', () => {
    const now = Date.parse('2026-01-10T12:00:00Z');
    expect(timeAgo('2026-01-10T11:55:00Z', now)).toBe('5 minut temu');
    expect(timeAgo('2026-01-10T11:59:50Z', now)).toBe('przed chwilą');
  });
});
