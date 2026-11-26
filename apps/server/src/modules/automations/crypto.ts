import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM sealing of integration secrets (tokens, webhook secrets). The key is derived from
 * SESSION_SECRET with HKDF, so rotating SESSION_SECRET makes stored secrets unreadable (they must
 * be entered again) — this is reported as "not configured", never as a crash.
 *
 * Format: "v1.<iv b64url>.<tag b64url>.<ciphertext b64url>"
 */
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

  open<T = unknown>(sealed: string): T | null {
    const [version, iv, tag, data] = sealed.split('.');
    if (version !== 'v1' || !iv || !tag || data === undefined) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
      return JSON.parse(plain) as T;
    } catch {
      return null;
    }
  }
}
