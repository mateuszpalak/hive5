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
  const doc = '# Incydent\n\n## Oś czasu\n\n- 10:00 start\n\n## Wpływ\n\nKlienci EU\n';

  it('appends at the end without a section', () => {
    expect(appendToSection(doc, 'Notatka')).toBe(`${doc}\nNotatka\n`);
    expect(appendToSection('', 'Pierwsza linia')).toBe('Pierwsza linia\n');
    expect(appendToSection(doc, '   ')).toBe(doc);
  });

  it('continues a list at the end of the matching section (case and diacritics insensitive)', () => {
    expect(appendToSection(doc, '- 10:05 rollback', 'os CZASU')).toBe('# Incydent\n\n## Oś czasu\n\n- 10:00 start\n- 10:05 rollback\n\n## Wpływ\n\nKlienci EU\n');
    expect(appendToSection(doc, '- 10:05 rollback', '## Oś czasu')).toContain('- 10:00 start\n- 10:05 rollback\n');
  });

  it('separates paragraphs with a blank line and keeps subsections inside the section', () => {
    const nested = '## Plan\n\nTekst\n\n### Szczegóły\n\nx\n\n## Inne\n';
    expect(appendToSection(nested, 'Dopisek', 'Plan')).toBe('## Plan\n\nTekst\n\n### Szczegóły\n\nx\n\nDopisek\n\n## Inne\n');
  });

  it('fills an empty section right after its heading', () => {
    expect(appendToSection('## Akcje\n## Inne\n', '- [ ] a', 'Akcje')).toBe('## Akcje\n\n- [ ] a\n\n## Inne\n');
  });

  it('creates a missing section at the end', () => {
    expect(appendToSection('# Doc\n', '- x', 'Wnioski')).toBe('# Doc\n\n## Wnioski\n\n- x\n');
    expect(appendToSection('', '- x', 'Wnioski')).toBe('## Wnioski\n\n- x\n');
  });

  it('ignores headings inside code fences', () => {
    const fenced = '## Kod\n\n```sh\n# komentarz\n```\n\n## Koniec\n';
    expect(appendToSection(fenced, 'po kodzie', 'Kod')).toBe('## Kod\n\n```sh\n# komentarz\n```\n\npo kodzie\n\n## Koniec\n');
    expect(appendToSection(fenced, 'x', 'komentarz')).toBe(`${fenced}\n## komentarz\n\nx\n`);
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
