import type { Json, JsonObject } from '@hive/contracts';
import { createSecretBox, isEncrypted, type SecretBox } from '../../sdk.ts';

export function marketplaceSecretBox(secret: string): SecretBox {
  return createSecretBox(secret, 'hive-marketplace-settings-v1');
}

export function publicSettings(stored: JsonObject): { settings: JsonObject; secretsSet: string[] } {
  const settings: JsonObject = {};
  const secretsSet: string[] = [];
  for (const [k, v] of Object.entries(stored)) {
    if (isEncrypted(v)) secretsSet.push(k);
    else settings[k] = v;
  }
  return { settings, secretsSet };
}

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
