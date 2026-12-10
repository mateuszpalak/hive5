import { describe, expect, it } from 'vitest';
import { createKeyedLock } from '../src/core/keyed-lock.ts';
import { createSecretBox, isEncrypted, SecretBoxFormatError } from '../src/core/secret-box.ts';

const SECRET = 'stored-ciphertext-fixture-secret-0123456789';

describe('createSecretBox', () => {
  it('round-trips in both formats and rejects a wrong key', () => {
    for (const format of [{ kind: 'hkdf-v1', salt: 'hive' }, { kind: 'sha256-bare' }] as const) {
      const box = createSecretBox(SECRET, 'test-info', format);
      const sealed = box.seal('plain text ąę');
      expect(sealed).not.toContain('plain');
      expect(sealed.split('.')).toHaveLength(format.kind === 'hkdf-v1' ? 4 : 3);
      expect(box.open(sealed)).toBe('plain text ąę');
      expect(() => createSecretBox('another-secret', 'test-info', format).open(sealed)).toThrow();
      expect(() => createSecretBox(SECRET, 'other-info', format).open(sealed)).toThrow();
    }
  });

  it('wraps values in the $enc envelope', () => {
    const box = createSecretBox(SECRET, 'test-info');
    const enc = box.encrypt('tok');
    expect(enc.$enc.startsWith('v1.')).toBe(true);
    expect(isEncrypted(enc)).toBe(true);
    expect(isEncrypted({ $enc: 1 })).toBe(false);
    expect(isEncrypted([enc])).toBe(false);
    expect(box.decrypt(enc)).toBe('tok');
  });

  it('reports a malformed value as SecretBoxFormatError', () => {
    const v1 = createSecretBox(SECRET, 'test-info');
    expect(() => v1.open('garbage')).toThrow(SecretBoxFormatError);
    expect(() => v1.open('v2.a.b.c')).toThrow(SecretBoxFormatError);
    expect(() => v1.open('v1.a.b')).toThrow(SecretBoxFormatError);
    expect(() => createSecretBox(SECRET, 'test-info', { kind: 'sha256-bare' }).open('a.b')).toThrow(SecretBoxFormatError);
  });
});

describe('createKeyedLock', () => {
  it('runs work for one key in order and other keys in parallel', async () => {
    const lock = createKeyedLock();
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a1 = lock.run('a', async () => {
      await gate;
      order.push('a1');
    });
    const a2 = lock.run('a', async () => {
      order.push('a2');
    });
    await lock.run('b', async () => {
      order.push('b');
    });
    expect(order).toEqual(['b']);
    expect(lock.size).toBeGreaterThanOrEqual(1);
    release();
    await Promise.all([a1, a2]);
    expect(order).toEqual(['b', 'a1', 'a2']);
  });

  it('keeps the queue going after a failure and forgets settled keys', async () => {
    const lock = createKeyedLock<number>();
    const failed = lock.run(1, () => Promise.reject(new Error('boom')));
    const next = lock.run(1, async () => 'ok');
    await expect(failed).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
    await Promise.allSettled(lock.pending());
    await Promise.resolve();
    expect(lock.size).toBe(0);
  });
});
