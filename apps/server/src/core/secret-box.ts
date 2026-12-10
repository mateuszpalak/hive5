import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

export type Encrypted = { $enc: string };

export interface SecretBox {
  seal(plain: string): string;
  open(sealed: string): string;
  encrypt(plain: string): Encrypted;
  decrypt(value: Encrypted): string;
}

export type SecretBoxFormat = { kind: 'hkdf-v1'; salt: string } | { kind: 'sha256-bare' };

export class SecretBoxFormatError extends Error {
  constructor() {
    super('Unknown format of the encrypted value');
    this.name = 'SecretBoxFormatError';
  }
}

const HKDF_V1_DEFAULT: SecretBoxFormat = { kind: 'hkdf-v1', salt: 'hive' };

function deriveKey(secret: string, info: string, format: SecretBoxFormat): Buffer {
  if (format.kind === 'sha256-bare') return createHash('sha256').update(`${info}:${secret}`).digest();
  return Buffer.from(hkdfSync('sha256', secret, format.salt, info, 32));
}

function splitSealed(sealed: string, versioned: boolean): { iv: string; tag: string; data: string } {
  const parts = sealed.split('.');
  const [iv, tag, data] = versioned ? (parts[0] === 'v1' ? parts.slice(1) : []) : parts;
  if (!iv || !tag || data === undefined) throw new SecretBoxFormatError();
  return { iv, tag, data };
}

export function createSecretBox(secret: string, info: string, format: SecretBoxFormat = HKDF_V1_DEFAULT): SecretBox {
  const key = deriveKey(secret, info, format);
  const versioned = format.kind === 'hkdf-v1';
  const seal = (plain: string): string => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const parts = [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url'));
    return (versioned ? ['v1', ...parts] : parts).join('.');
  };
  const open = (sealed: string): string => {
    const { iv, tag, data } = splitSealed(sealed, versioned);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  };
  return { seal, open, encrypt: (plain) => ({ $enc: seal(plain) }), decrypt: (value) => open(value.$enc) };
}

export function isEncrypted(v: unknown): v is Encrypted {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { $enc?: unknown }).$enc === 'string';
}
