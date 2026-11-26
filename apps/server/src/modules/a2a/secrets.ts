import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Credentials of remote A2A agents are stored as `{ "$enc": "v1.<iv>.<tag>.<ciphertext>" }`
 * (AES-256-GCM, key derived from SESSION_SECRET with HKDF, module-specific info string) and are
 * never returned by the API. Rotating SESSION_SECRET makes them unreadable (enter them again).
 */
export interface Encrypted {
  $enc: string;
}

export interface SecretBox {
  encrypt(plain: string): Encrypted;
  decrypt(value: Encrypted): string;
}

export function createSecretBox(secret: string): SecretBox {
  const key = Buffer.from(hkdfSync('sha256', secret, 'hive', 'hive-a2a-remote-agents-v1', 32));
  return {
    encrypt(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return { $enc: ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.') };
    },
    decrypt(value) {
      const [v, iv, tag, ct] = value.$enc.split('.');
      if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('Nieznany format zaszyfrowanej wartości');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
    },
  };
}

export function isEncrypted(v: unknown): v is Encrypted {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { $enc?: unknown }).$enc === 'string';
}
