import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { Device } from './devices.ts';

export const pairingStartBodySchema = z.object({
  name: z.string().trim().min(1, 'Enter a device name').max(80),
  os: z.string().trim().max(40).default(''),
  runnerVersion: z.string().trim().max(40).optional(),
});
export type PairingStartBody = z.input<typeof pairingStartBodySchema>;

export interface PairingStartResponse {
  pairingId: Id;
  userCode: string;
  verificationUrl: string;
  pollToken: string;
  intervalSeconds: number;
  expiresAt: IsoDate;
}

export const PAIRING_USER_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export const pairingApproveBodySchema = z.object({
  userCode: z.string().trim().toUpperCase().regex(PAIRING_USER_CODE_RE, 'Invalid pairing code'),
  name: z.string().trim().min(1).max(80).optional(),
  useAsMyDevice: z.boolean().optional(),
});

export const pairingPollBodySchema = z.object({ pollToken: z.string().min(16).max(200) });

export type PairingPollResponse = { status: 'pending'; expiresAt: IsoDate } | { status: 'approved'; device: Device; token: string } | { status: 'denied' } | { status: 'expired' };

export const RUNNER_PAIRING_TOKEN_PREFIX = 'hive_rpt_';
export const RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN = 15;
export const RUNNER_PAIRING_TOKEN_TTL_MAX_MIN = 60;

export const createRunnerPairingTokenBodySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  ttlMinutes: z.number().int().min(1).max(RUNNER_PAIRING_TOKEN_TTL_MAX_MIN).default(RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN),
  useAsMyDevice: z.boolean().default(false),
});
export type CreateRunnerPairingTokenBody = z.input<typeof createRunnerPairingTokenBodySchema>;

export type RunnerPairingTokenStatus = 'active' | 'used' | 'expired' | 'revoked';

export interface RunnerPairingTokenInfo {
  id: Id;
  scope: 'runner';
  name: string | null;
  useAsMyDevice: boolean;
  createdBy: Id;
  createdAt: IsoDate;
  expiresAt: IsoDate;
  usedAt: IsoDate | null;
  deviceId: Id | null;
  status: RunnerPairingTokenStatus;
}

export interface RunnerPairingTokenCreated extends RunnerPairingTokenInfo {
  token: string;
}

export interface RunnerPairingTokensResponse {
  tokens: RunnerPairingTokenInfo[];
}

export const redeemRunnerPairingTokenBodySchema = pairingStartBodySchema;

export const HOST_RUNNER_SECRET_PREFIX = 'hive_host_';
export const HOST_RUNNER_POLL_INTERVAL_S = 10;
export const HOST_RUNNER_CLAIM_TTL_MIN = 15;

export const hostRunnerPollBodySchema = pairingStartBodySchema;

export type HostRunnerPollResponse = { status: 'unclaimed'; intervalSeconds: number } | { status: 'claimed'; pairingToken: string };

export type HostRunnerState = 'none' | 'unclaimed' | 'connecting' | 'claimed' | 'removed';

export interface HostRunnerInfo {
  state: HostRunnerState;
  online: boolean;
  name: string | null;
  os: string | null;
  runnerVersion: string | null;
  lastSeenAt: IsoDate | null;
  canClaim: boolean;
  claimedBy: Id | null;
  claimedAt: IsoDate | null;
  deviceId: Id | null;
}
