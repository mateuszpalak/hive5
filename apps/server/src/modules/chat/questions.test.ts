import { describe, expect, it } from 'vitest';
import { questionOf } from './questions.ts';

describe('questionOf', () => {
  it('finds the question of a message', () => {
    expect(questionOf('Zrobione. Czy mam też wdrożyć wersję 2.1?')).toBe('Czy mam też wdrożyć wersję 2.1?');
    expect(questionOf('Zobacz https://example.com/a?b=1 — gotowe.')).toBeNull();
    expect(questionOf('```ts\nconst a = b ? c : d;\n```\nGotowe.')).toBeNull();
    expect(questionOf('- Który termin pasuje: wtorek czy środa?\n\nDzięki!')).toBe('Który termin pasuje: wtorek czy środa?');
  });
});
