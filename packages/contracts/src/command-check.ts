import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { EgressNetworkPolicy } from './egress.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const COMMAND_CHECK_LIMITS = { commands: 5, name: 60, output: 8000, totalMs: 1_800_000, answerMs: 1_860_000 } as const;

export const checkNameSchema = z
  .string()
  .trim()
  .max(COMMAND_CHECK_LIMITS.name)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/);

export const DEVICE_COMMAND_CHECK_REASONS = ['invalid', 'busy', 'no_files', 'missing_variables', 'isolation', 'could_not_start', 'setup_failed', 'timed_out'] as const;
export const COMMAND_CHECK_BLOCKERS = ['not_approved', 'no_version', 'no_environment', 'needs_consent', 'offline', 'device_outdated'] as const;
export const COMMAND_CHECK_REASONS = [...DEVICE_COMMAND_CHECK_REASONS, 'unknown_name', 'needs_consent', 'offline', 'device_outdated', 'interrupted'] as const;
export type CommandCheckBlocker = (typeof COMMAND_CHECK_BLOCKERS)[number];
export type CommandCheckReason = (typeof COMMAND_CHECK_REASONS)[number];

const outputSchema = z.string().max(COMMAND_CHECK_LIMITS.output).nullable();

export const deviceCommandResultSchema = z.object({
  commit: z.string().regex(/^[0-9a-f]{40,64}$/),
  commands: z
    .array(
      z.object({
        name: z.string().max(200),
        reason: tolerantEnum(DEVICE_COMMAND_CHECK_REASONS, 'could_not_start').nullable(),
        exitCode: z.number().int().nullable(),
        output: outputSchema,
        durationMs: z.number().int().nonnegative(),
      }),
    )
    .max(COMMAND_CHECK_LIMITS.commands),
});
export type DeviceCommandResult = z.infer<typeof deviceCommandResultSchema>;

export const deviceCommandErrorSchema = z.object({
  code: tolerantEnum(DEVICE_COMMAND_CHECK_REASONS, 'could_not_start'),
  message: z.string().max(2000),
  output: outputSchema.default(null),
});

export interface NamedCommand {
  name: string;
  command: string;
}

export interface VersionFiles {
  cwd: string;
  commit: string;
  tree: string;
  network: EgressNetworkPolicy | null;
}

export type CommandCheckOutcome = { ok: true; result: DeviceCommandResult } | { ok: false; reason: CommandCheckReason; detail: string; output: string | null };

export interface CommandCheckDevice {
  deviceId: Id;
  ownerId: Id;
  ownerName: string;
  commands: NamedCommand[];
  blocker: Extract<CommandCheckBlocker, 'needs_consent' | 'offline' | 'device_outdated'> | null;
}

export interface EvidenceCommandCheck {
  name: string;
  command: string | null;
  state: 'not_run' | 'running' | 'finished';
  reason: CommandCheckReason | null;
  detail: string | null;
  exitCode: number | null;
  output: string | null;
  commitSha: string | null;
  version: number | null;
  attempt: number;
  outdated: boolean;
  startedByName: string | null;
  finishedAt: IsoDate | null;
}

export interface EvidenceDevice {
  blocker: CommandCheckBlocker | null;
  ownerName: string | null;
  canRun: boolean;
  running: boolean;
}

export const evidenceCommandCheckSchema = conforms<EvidenceCommandCheck>()(
  z.object({
    name: z.string(),
    command: z.string().nullable(),
    state: z.enum(['not_run', 'running', 'finished']),
    reason: tolerantEnum(COMMAND_CHECK_REASONS, 'could_not_start').nullable(),
    detail: z.string().nullable(),
    exitCode: z.number().int().nullable(),
    output: z.string().nullable(),
    commitSha: z.string().nullable(),
    version: z.number().int().nullable(),
    attempt: z.number().int(),
    outdated: z.boolean(),
    startedByName: z.string().nullable(),
    finishedAt: isoDateSchema.nullable(),
  }),
);

export const evidenceDeviceSchema = conforms<EvidenceDevice>()(
  z.object({ blocker: tolerantEnum(COMMAND_CHECK_BLOCKERS, 'no_environment').nullable(), ownerName: z.string().nullable(), canRun: z.boolean(), running: z.boolean() }),
);

export const runCommandChecksBodySchema = z.object({ versionId: idSchema });

export function commandPassed(check: EvidenceCommandCheck | null): boolean | null {
  if (!check || check.state !== 'finished' || check.outdated || check.reason !== null || check.exitCode === null) return null;
  return check.exitCode === 0;
}
