import { describe, expect, it } from 'vitest';
import { isItemRelativePath, itemPathSchema } from './item-path.ts';

describe('isItemRelativePath', () => {
  it.each(['SKILL.md', 'workflow.json', 'sub/x.json', 'a/b/c.md', './SKILL.md', 'a..b.md', '..hidden.md'])('accepts %s', (path) => {
    expect(isItemRelativePath(path)).toBe(true);
    expect(itemPathSchema.safeParse(path).success).toBe(true);
  });

  it.each(['', '..', '../x', 'a/../../x', 'sub/..', '/etc/passwd', 'C:/x', 'c:x', 'sub\\x.json', '..\\x', 'a\0b'])('refuses %j', (path) => {
    expect(isItemRelativePath(path)).toBe(false);
    expect(itemPathSchema.safeParse(path).success).toBe(false);
  });
});
