import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { z } from 'zod';

export type SecretBoxFailure = 'malformed' | 'unreadable' | 'shape';

export type SecretBoxResult<T> = { ok: true; value: T } | { ok: false; reason: SecretBoxFailure };

export class SecretBox {
  readonly #key: Buffer;

  constructor(secret: string, info = 'hive/automations/integrations') {
    this.#key = Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.from('hive-secretbox'), Buffer.from(info), 32));
  }

  seal(value: unknown): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
  }

  open<S extends z.ZodType>(sealed: string, schema: S): SecretBoxResult<z.output<S>> {
    const [version, iv, tag, data] = sealed.split('.');
    if (version !== 'v1' || !iv || !tag || data === undefined) return { ok: false, reason: 'malformed' };
    let raw: unknown;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
      raw = JSON.parse(plain);
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
    const parsed = schema.safeParse(raw);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: 'shape' };
  }
}
