import { describe, expect, it } from 'vitest';
import { markdownToPlain } from './plain-text';

describe('markdownToPlain', () => {
  it('drops emphasis, code, links and search marks', () => {
    expect(markdownToPlain('**Pilne:** zobacz <mark>raport</mark> w [dokumencie](https://x.pl) i `npm test`')).toBe('Pilne: zobacz raport w dokumencie i npm test');
  });

  it('handles fragments cut by a search headline', () => {
    expect(markdownToPlain('…ważne* dla **zespołu')).toBe('…ważne dla zespołu');
  });

  it('turns mention markup into @Name and strips block markers', () => {
    expect(markdownToPlain('## Plan\n- @[Ala Kowalska](user:11111111-1111-4111-8111-111111111111) robi _review_\n> cytat')).toBe('Plan @Ala Kowalska robi review cytat');
  });

  it('keeps snake_case identifiers', () => {
    expect(markdownToPlain('zmienna agent_runner_id')).toBe('zmienna agent_runner_id');
  });

  it('drops the marks of a collapsible section and keeps its title and text (PLQ-967)', () => {
    expect(markdownToPlain('Before\n+++ ## Details\ntext\n+++\nafter')).toBe('Before Details text after');
  });
});
