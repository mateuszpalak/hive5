import { describe, expect, it } from 'vitest';
import { questionOf } from './questions.ts';

describe('questionOf', () => {
  it('finds the question of a message', () => {
    expect(questionOf('Done. Should I also deploy version 2.1?')).toBe('Should I also deploy version 2.1?');
    expect(questionOf('See https://example.com/a?b=1, done.')).toBeNull();
    expect(questionOf('```ts\nconst a = b ? c : d;\n```\nGotowe.')).toBeNull();
    expect(questionOf('- Which date works: Tuesday or Wednesday?\n\nThanks!')).toBe('Which date works: Tuesday or Wednesday?');
  });
});
