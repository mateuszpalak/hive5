import { describe, expect, it } from 'vitest';
import { isRepoRelativePath } from './diff-comments.ts';

describe('isRepoRelativePath', () => {
  it('accepts plain repository paths', () => {
    for (const path of ['a.ts', 'src/pay.ts', 'a[b].ts', '.github/workflows/ci.yml']) expect(isRepoRelativePath(path)).toBe(true);
  });

  it('refuses absolute, magic, empty, dot and parent segments and a trailing slash', () => {
    for (const path of ['/etc/passwd', ':(top)a', '.', './src/pay.ts', 'src/', 'src//pay.ts', '../x', 'src/../../x', 'src\\..\\x', 'a\0b']) expect(isRepoRelativePath(path)).toBe(false);
  });
});
