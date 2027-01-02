import { z } from 'zod';
import { checkNameSchema, COMMAND_CHECK_LIMITS } from './command-check.ts';
import type { Id, IsoDate } from './primitives.ts';

export const ENVIRONMENT_LIMITS = { command: 2000, healthPath: 500, variables: 50, output: 8000 } as const;

export const ENVIRONMENT_STATES = ['waiting_approval', 'setup', 'starting', 'ready', 'failed', 'stopped', 'unavailable'] as const;
export type EnvironmentState = (typeof ENVIRONMENT_STATES)[number];
export const LIVE_ENVIRONMENT_STATES: readonly EnvironmentState[] = ['waiting_approval', 'setup', 'starting', 'ready'];

export const ENVIRONMENT_STEPS = ['setup', 'start', 'health'] as const;
export type EnvironmentStep = (typeof ENVIRONMENT_STEPS)[number];

export const DEVICE_ENVIRONMENT_REASONS = ['missing_variables', 'read_only', 'denied', 'network_off', 'isolation', 'could_not_start', 'exited', 'timed_out', 'restarted'] as const;
export const ENVIRONMENT_REASONS = [...DEVICE_ENVIRONMENT_REASONS, 'needs_consent', 'device_outdated'] as const;
export type EnvironmentReason = (typeof ENVIRONMENT_REASONS)[number];

const RESERVED_VARIABLES = new Set([
  'PORT',
  'PATH',
  'DATABASE_URL',
  'SESSION_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_CLIENT_ID',
  'HIVE_SECRETS_FILE',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'NODE_OPTIONS',
]);
const RESERVED_VARIABLE_PREFIXES = ['HIVE5_CORE_', 'DYLD_'];

const isReservedVariable = (name: string) => RESERVED_VARIABLES.has(name) || RESERVED_VARIABLE_PREFIXES.some((prefix) => name.startsWith(prefix));

const commandSchema = z
  .string()
  .trim()
  .min(1)
  .max(ENVIRONMENT_LIMITS.command)
  // eslint-disable-next-line no-control-regex
  .regex(/^[^\u0000-\u0008\u000a-\u001f\u007f]*$/);

export const environmentVariableSchema = z
  .string()
  .max(100)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
  .refine((name) => !isReservedVariable(name));

export const repoEnvironmentCommandsSchema = z.object({
  setup: commandSchema.nullable(),
  start: commandSchema,
  port: z.number().int().min(1024).max(65_535),
  healthPath: z
    .string()
    .max(ENVIRONMENT_LIMITS.healthPath)
    .regex(/^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/?]*$/),
  variables: z
    .array(environmentVariableSchema)
    .max(ENVIRONMENT_LIMITS.variables)
    .refine((names) => new Set(names).size === names.length),
  browser: z.boolean().default(false),
  checks: z
    .array(z.object({ name: checkNameSchema, command: commandSchema }))
    .max(COMMAND_CHECK_LIMITS.commands)
    .refine((checks) => new Set(checks.map((c) => c.name.toLowerCase())).size === checks.length)
    .default([]),
});
export type RepoEnvironmentCommands = z.infer<typeof repoEnvironmentCommandsSchema>;

export const repoEnvironmentSchema = repoEnvironmentCommandsSchema.extend({
  repoId: z.string(),
  fingerprint: z.string(),
  updatedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  updatedAt: z.string(),
  allowedOnMyDevices: z.boolean(),
});
export interface RepoEnvironment extends RepoEnvironmentCommands {
  repoId: Id;
  fingerprint: string;
  updatedBy: { id: Id; name: string } | null;
  updatedAt: IsoDate;
  allowedOnMyDevices: boolean;
}

export const repoEnvironmentResponseSchema = z.object({ environment: repoEnvironmentSchema.nullable() });
export type RepoEnvironmentResponse = z.infer<typeof repoEnvironmentResponseSchema>;

export const repoEnvironmentsResponseSchema = z.object({ environments: z.array(repoEnvironmentSchema) });
export type RepoEnvironmentsResponse = z.infer<typeof repoEnvironmentsResponseSchema>;

export const repoEnvironmentConsentBodySchema = z.object({ fingerprint: z.string().min(1).max(100) });

export const environmentReportSchema = z.object({
  state: z.enum(ENVIRONMENT_STATES),
  step: z.enum(ENVIRONMENT_STEPS).nullable(),
  reason: z.enum(DEVICE_ENVIRONMENT_REASONS).nullable(),
  url: z
    .string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
    .nullable(),
  missing: z.array(z.string().max(100)).max(ENVIRONMENT_LIMITS.variables),
  exitCode: z.number().int().nullable(),
  output: z.string().max(ENVIRONMENT_LIMITS.output).nullable(),
});
export type EnvironmentReport = z.infer<typeof environmentReportSchema>;

export const runEnvironmentSchema = environmentReportSchema.extend({
  reason: z.enum(ENVIRONMENT_REASONS).nullable(),
  runId: z.string(),
  deviceId: z.string(),
  repoId: z.string(),
  projectId: z.string(),
  updatedAt: z.string(),
});
export type RunEnvironment = z.infer<typeof runEnvironmentSchema>;

export const runEnvironmentResponseSchema = z.object({ environment: runEnvironmentSchema.nullable() });
export type RunEnvironmentResponse = z.infer<typeof runEnvironmentResponseSchema>;

export interface RunnerJobEnvironment extends Omit<RepoEnvironmentCommands, 'checks'> {
  repoId: Id;
}

export interface RepoEnvironmentOutcome {
  state: 'ready' | 'failed';
  step: EnvironmentStep | null;
  at: IsoDate;
}

export interface RepoEnvironmentTrial {
  configured: boolean;
  outcome: RepoEnvironmentOutcome | null;
}
