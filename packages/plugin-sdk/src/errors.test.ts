import { describe, expect, it } from 'vitest';
import { redactSecrets, safeErrorText, withoutAbsolutePaths } from './errors.ts';

describe('error text for people', () => {
  it('hides absolute paths but keeps URLs', () => {
    expect(withoutAbsolutePaths("EACCES: permission denied, mkdir '/srv/hive/data/users/u1'")).toBe("EACCES: permission denied, mkdir '<path>'");
    expect(withoutAbsolutePaths('spawn /usr/local/bin/claude ENOENT')).toBe('spawn <path> ENOENT');
    expect(withoutAbsolutePaths('C:\\Users\\me\\codex.exe failed')).toBe('<path> failed');
    expect(withoutAbsolutePaths('see https://a.example/x/y')).toBe('see https://a.example/x/y');
    expect(withoutAbsolutePaths('spawn C:\\Users\\RUNNER~1\\AppData\\claude.exe ENOENT')).toBe('spawn <path> ENOENT');
    expect(withoutAbsolutePaths('mkdir /home/łukasz/hive data/x failed')).toBe('mkdir <path> data/x failed');
    expect(withoutAbsolutePaths("mkdir '/home/łukasz/hive data/x' failed")).toBe("mkdir '<path>' failed");
    expect(withoutAbsolutePaths('open "C:\\Program Files\\Hive5\\x.json"')).toBe('open "<path>"');
    expect(withoutAbsolutePaths("mkdir '/srv/hive/data failed")).toBe("mkdir '<path> failed");
    expect(withoutAbsolutePaths('read "/srv/hive/x\' failed')).toBe('read "<path>\' failed');
    expect(withoutAbsolutePaths(withoutAbsolutePaths("mkdir '/srv/x' failed"))).toBe("mkdir '<path>' failed");
    expect(withoutAbsolutePaths('ratio 1 / 2 and / alone')).toBe('ratio 1 / 2 and / alone');
  });

  it('redacts a very long message quickly', () => {
    const huge = 'a'.repeat(300_000);
    const started = performance.now();
    expect(redactSecrets(huge)).toBe(huge);
    expect(safeErrorText(new Error(huge), 300)).toHaveLength(300);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('hides tokens and e-mail addresses and bounds the length', () => {
    expect(safeErrorText(new Error('Bearer abc.def for ala@example.com in /home/ala'), 200)).toBe('Bearer [hidden] for [e-mail] in <path>');
    expect(safeErrorText('x'.repeat(50), 10)).toHaveLength(10);
  });
});
