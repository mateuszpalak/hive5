import type { z } from 'zod';
import { createSecretBox, SecretBoxFormatError, type SecretBox } from '../../sdk.ts';

export type SecretBoxFailure = 'malformed' | 'unreadable' | 'shape';

export type SecretBoxResult<T> = { ok: true; value: T } | { ok: false; reason: SecretBoxFailure };

export class JsonSecretBox {
  readonly #box: SecretBox;

  constructor(secret: string, info = 'hive/automations/integrations') {
    this.#box = createSecretBox(secret, info, { kind: 'hkdf-v1', salt: 'hive-secretbox' });
  }

  seal(value: unknown): string {
    return this.#box.seal(JSON.stringify(value));
  }

  open<S extends z.ZodType>(sealed: string, schema: S): SecretBoxResult<z.output<S>> {
    let raw: unknown;
    try {
      raw = JSON.parse(this.#box.open(sealed));
    } catch (err) {
      return { ok: false, reason: err instanceof SecretBoxFormatError ? 'malformed' : 'unreadable' };
    }
    const parsed = schema.safeParse(raw);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: 'shape' };
  }
}
