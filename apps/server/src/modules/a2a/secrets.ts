import { createSecretBox, type SecretBox } from '../../sdk.ts';

export function a2aSecretBox(secret: string): SecretBox {
  return createSecretBox(secret, 'hive-a2a-remote-agents-v1');
}
