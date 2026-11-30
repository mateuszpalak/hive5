import { describe, expect, it } from 'vitest';
import { appendToSection, exceedsLimit, lineStats, normalizeBody } from './text.ts';

describe('normalizeBody', () => {
  it('uses LF and a single trailing newline', () => {
    expect(normalizeBody('a\r\nb\r\n\r\n\n')).toBe('a\nb\n');
    expect(normalizeBody('   \n')).toBe('');
    expect(normalizeBody('')).toBe('');
  });
});

describe('appendToSection', () => {
  const doc = '# Incident\n\n## Café log\n\n- 10:00 start\n\n## Impact\n\nEU customers\n';

  it('appends at the end without a section', () => {
    expect(appendToSection(doc, 'Note')).toBe(`${doc}\nNote\n`);
    expect(appendToSection('', 'First line')).toBe('First line\n');
    expect(appendToSection(doc, '   ')).toBe(doc);
  });

  it('continues a list at the end of the matching section (case and diacritics insensitive)', () => {
    expect(appendToSection(doc, '- 10:05 rollback', 'cafe LOG')).toBe('# Incident\n\n## Café log\n\n- 10:00 start\n- 10:05 rollback\n\n## Impact\n\nEU customers\n');
    expect(appendToSection(doc, '- 10:05 rollback', '## Café log')).toContain('- 10:00 start\n- 10:05 rollback\n');
  });

  it('separates paragraphs with a blank line and keeps subsections inside the section', () => {
    const nested = '## Plan\n\nText\n\n### Details\n\nx\n\n## Other\n';
    expect(appendToSection(nested, 'Addendum', 'Plan')).toBe('## Plan\n\nText\n\n### Details\n\nx\n\nAddendum\n\n## Other\n');
  });

  it('fills an empty section right after its heading', () => {
    expect(appendToSection('## Actions\n## Other\n', '- [ ] a', 'Actions')).toBe('## Actions\n\n- [ ] a\n\n## Other\n');
  });

  it('creates a missing section at the end', () => {
    expect(appendToSection('# Doc\n', '- x', 'Wnioski')).toBe('# Doc\n\n## Wnioski\n\n- x\n');
    expect(appendToSection('', '- x', 'Wnioski')).toBe('## Wnioski\n\n- x\n');
  });

  it('ignores headings inside code fences', () => {
    const fenced = '## Code\n\n```sh\n# comment\n```\n\n## End\n';
    expect(appendToSection(fenced, 'after the code', 'Code')).toBe('## Code\n\n```sh\n# comment\n```\n\nafter the code\n\n## End\n');
    expect(appendToSection(fenced, 'x', 'comment')).toBe(`${fenced}\n## comment\n\nx\n`);
  });
});

describe('lineStats / exceedsLimit', () => {
  it('counts added and removed lines', () => {
    expect(lineStats('a\nb\nc', 'a\nc\nd\ne')).toEqual({ added: 2, removed: 1 });
    expect(lineStats('', 'x')).toEqual({ added: 1, removed: 0 });
  });

  it('measures bytes, not characters', () => {
    expect(exceedsLimit('ż'.repeat(130_000))).toBe(false);
    expect(exceedsLimit('ż'.repeat(132_000))).toBe(true);
  });
});
