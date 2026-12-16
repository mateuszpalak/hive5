import { describe, expect, it } from 'vitest';
import { safeErrorText, withoutAbsolutePaths } from './errors.ts';

describe('error text for people', () => {
  it('hides absolute paths but keeps URLs', () => {
    expect(withoutAbsolutePaths("EACCES: permission denied, mkdir '/srv/hive/data/users/u1'")).toBe("EACCES: permission denied, mkdir '<path>'");
    expect(withoutAbsolutePaths('spawn /usr/local/bin/claude ENOENT')).toBe('spawn <path> ENOENT');
    expect(withoutAbsolutePaths('C:\\Users\\me\\codex.exe failed')).toBe('<path> failed');
    expect(withoutAbsolutePaths('see https://a.example/x/y')).toBe('see https://a.example/x/y');
  });

  it('hides tokens and e-mail addresses and bounds the length', () => {
    expect(safeErrorText(new Error('Bearer abc.def for ala@example.com in /home/ala'), 200)).toBe('Bearer [hidden] for [e-mail] in <path>');
    expect(safeErrorText('x'.repeat(50), 10)).toHaveLength(10);
  });
});
