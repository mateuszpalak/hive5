import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { Json, JsonObject } from '@hive/contracts';

/**
 * Installation settings may contain secrets (API tokens). They are stored as
 * `{ "$enc": "v1.<iv>.<tag>.<ciphertext>" }` (AES-256-GCM, key derived from SESSION_SECRET with
 * HKDF) and are never returned by the API — clients only learn which secret keys are set.
 * Rotating SESSION_SECRET makes stored secrets unreadable (they have to be entered again).
 */
export interface SecretBox {
  encrypt(plain: string): { $enc: string };
  decrypt(value: { $enc: string }): string;
}

export function createSecretBox(secret: string): SecretBox {
  const key = Buffer.from(hkdfSync('sha256', secret, 'hive', 'hive-marketplace-settings-v1', 32));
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

export function isEncrypted(v: unknown): v is { $enc: string } {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { $enc?: unknown }).$enc === 'string';
}

/** Settings without secrets + the list of secret keys that have a value. */
export function publicSettings(stored: JsonObject): { settings: JsonObject; secretsSet: string[] } {
  const settings: JsonObject = {};
  const secretsSet: string[] = [];
  for (const [k, v] of Object.entries(stored)) {
    if (isEncrypted(v)) secretsSet.push(k);
    else settings[k] = v;
  }
  return { settings, secretsSet };
}

/** Decrypt every secret (for plugins). Unreadable secrets are dropped. */
export function revealSettings(box: SecretBox, stored: JsonObject, onError?: (key: string, err: unknown) => void): JsonObject {
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(stored)) {
    if (!isEncrypted(v)) {
      out[k] = v;
      continue;
    }
    try {
      out[k] = box.decrypt(v);
    } catch (err) {
      onError?.(k, err);
    }
  }
  return out;
}

export type SettingsPatchValue = Json | undefined;
