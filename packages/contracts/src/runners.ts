import { z } from 'zod';
import type { AgentPermissionMode, AgentRunEvent, Id, IsoDate, RunStatus } from './domain.ts';
import type { AgentRunResult } from './services.ts';

/**
 * Runners (PLAN §4a): where an agent run executes.
 *
 *   runnerTarget = 'server' | 'device:<deviceId>' | 'my-device'
 *
 * The server runner executes in the server process. Device runners (the desktop app's local
 * runner) connect to `/ws/runner` with a device token, receive `run.start / run.steer /
 * run.interrupt` and stream back `AgentRunEvent`s — the SAME format the server runner produces,
 * so the run page, chat streaming and workflows do not care where a run executes.
 */

export type RunnerTarget = 'server' | 'my-device' | `device:${string}`;

export const RUNNER_TARGET_RE = /^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/;

export function parseRunnerTarget(value: string | null | undefined): { kind: 'server' } | { kind: 'my-device' } | { kind: 'device'; deviceId: string } | null {
  const v = (value ?? 'server').trim() || 'server';
  if (!RUNNER_TARGET_RE.test(v)) return null;
  if (v === 'server') return { kind: 'server' };
  if (v === 'my-device') return { kind: 'my-device' };
  return { kind: 'device', deviceId: v.slice('device:'.length) };
}

/** What a runner needs to execute one agent turn (prepared by the agents module). */
export interface RunnerJob {
  runId: Id;
  agentId: Id;
  orgId: Id;
  actingUserId: Id;
  prompt: string;
  systemPrompt: string;
  provider: string;
  model: string | null;
  permissionMode: AgentPermissionMode;
  projectId: Id | null;
  taskId: Id | null;
  /** provider session to resume (conversation continuity) */
  resumeSessionId: string | null;
}

/** Events a runner reports for one execution. */
export interface RunnerSink {
  event(event: AgentRunEvent): void;
  done(result: Omit<AgentRunResult, 'runId'> & { providerSessionId?: string | null }): void;
}

export interface RunnerExecution {
  steer(text: string): Promise<void>;
  interrupt(reason?: string): Promise<void>;
}

/**
 * A place that executes agent runs. The server runner and device runners implement it; the
 * agents module only talks to this interface.
 */
export interface Runner {
  readonly id: string;
  readonly kind: 'server' | 'device';
  isAvailable(): boolean;
  start(job: RunnerJob, sink: RunnerSink): Promise<RunnerExecution>;
}

// ---------------------------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------------------------

export interface Device {
  id: Id;
  orgId: Id;
  ownerId: Id;
  ownerName?: string | null;
  name: string;
  os: string;
  online: boolean;
  /** users the owner shared the device with */
  sharedWith: Id[];
  createdAt: IsoDate;
  lastSeenAt: IsoDate | null;
  revokedAt: IsoDate | null;
  /** runner version reported on connect */
  runnerVersion?: string | null;
}

export const registerDeviceBodySchema = z.object({
  name: z.string().trim().min(1, 'Podaj nazwę urządzenia').max(80),
  os: z.string().trim().max(40).default(''),
});

export const shareDeviceBodySchema = z.object({ userId: z.string().uuid() });

export interface RegisterDeviceResponse {
  device: Device;
  /** shown once — the runner authenticates /ws/runner with it */
  token: string;
}

export interface DevicesResponse {
  devices: Device[];
}

// ---------------------------------------------------------------------------------------------
// /ws/runner protocol
// ---------------------------------------------------------------------------------------------

export const RUNNER_PROTOCOL_VERSION = 1;

/** server → device */
export type RunnerServerMessage =
  | { t: 'hello'; deviceId: Id; protocol: number }
  | { t: 'run.start'; job: RunnerJob }
  | { t: 'run.steer'; runId: Id; text: string }
  | { t: 'run.interrupt'; runId: Id; reason?: string }
  | { t: 'pong'; id?: string }
  | { t: 'error'; code: string; message: string };

const runStatusSchema = z.enum(['queued', 'running', 'blocked', 'waiting_for_runner', 'succeeded', 'failed', 'cancelled']) satisfies z.ZodType<RunStatus>;

/** device → server (events are validated loosely: same AgentRunEvent union as the server runner) */
export const runnerClientMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('hello'), runnerVersion: z.string().max(40).optional(), os: z.string().max(40).optional() }),
  z.object({ t: z.literal('ping'), id: z.string().max(40).optional() }),
  z.object({ t: z.literal('run.accepted'), runId: z.string().uuid() }),
  z.object({ t: z.literal('run.event'), runId: z.string().uuid(), event: z.object({ type: z.string().min(1).max(40) }).passthrough() }),
  z.object({
    t: z.literal('run.done'),
    runId: z.string().uuid(),
    status: runStatusSchema,
    result: z.string().max(1_000_000).nullable().default(null),
    error: z.string().max(20_000).nullable().default(null),
    providerSessionId: z.string().max(200).nullable().optional(),
  }),
]);
export type RunnerClientMessage = z.infer<typeof runnerClientMessageSchema>;

export const DEVICE_TOKEN_PREFIX = 'hive_dev_';
