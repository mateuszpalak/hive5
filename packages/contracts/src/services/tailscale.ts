import type { Id } from '../primitives.ts';
import type { TailscaleAuthKeyCreated } from '../tailscale.ts';

export interface TailscaleAuthKeyRequest {
  orgId: Id;
  userId: Id;
  ip: string | null;
  tags: string[];
  expiryMinutes: number;
}

export interface TailscaleService {
  createAuthKey(input: TailscaleAuthKeyRequest): Promise<TailscaleAuthKeyCreated>;
  discardAuthKey(orgId: Id, keyId: string): Promise<void>;
}
