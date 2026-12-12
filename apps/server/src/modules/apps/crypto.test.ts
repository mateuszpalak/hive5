import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { JsonSecretBox } from './crypto.ts';

const secretsSchema = z.record(z.string(), z.string());

describe('JsonSecretBox', () => {
  it('round-trips and rejects tampering / wrong key', () => {
    const box = new JsonSecretBox('a'.repeat(40));
    const sealed = box.seal({ token: 'ghp_x' });
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('ghp_x');
    expect(box.open(sealed, secretsSchema)).toEqual({ ok: true, value: { token: 'ghp_x' } });
    expect(new JsonSecretBox('b'.repeat(40)).open(sealed, secretsSchema)).toEqual({ ok: false, reason: 'unreadable' });
    const parts = sealed.split('.');
    expect(box.open([...parts.slice(0, 3), `${parts[3]!.slice(0, -2)}AA`].join('.'), secretsSchema)).toEqual({ ok: false, reason: 'unreadable' });
    expect(box.open('garbage', secretsSchema)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('opens integration secrets stored by the pre-PLQ-649 code', () => {
    const stored = 'v1.QZM7z8tKqymaut7D.n1VOUuna01Pb_IR5pJP5iA.q6MHLhU_YoOfNa1c9DofE8AQR_M3BJFH7SSfhW2dYeQkkCknToULf7c0vIti73M';
    expect(new JsonSecretBox('stored-ciphertext-fixture-secret-0123456789').open(stored, z.record(z.string(), z.string()))).toEqual({
      ok: true,
      value: { token: 'lin_api_key', webhookSecret: 'whsec' },
    });
  });

  it('reports decrypted JSON of the wrong shape as a typed failure', () => {
    const box = new JsonSecretBox('a'.repeat(40));
    expect(box.open(box.seal({ token: 42 }), secretsSchema)).toEqual({ ok: false, reason: 'shape' });
    expect(box.open(box.seal(['ghp_x']), secretsSchema)).toEqual({ ok: false, reason: 'shape' });
    expect(box.open(box.seal('ghp_x'), z.string())).toEqual({ ok: true, value: 'ghp_x' });
  });
});
