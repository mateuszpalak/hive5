import { z } from 'zod';
import type { Id, IsoDate, JsonObject } from './primitives.ts';
import type { RunProvenance } from './runs.ts';
import type { WorkflowRunStatus, WorkflowStepStatus } from './workflows.ts';
import type { RunRunnerBlockReason, RunRunnerDevice, RunRunnerServerMode } from './run-runner.ts';
import { RUN_RUNNER_BLOCK_REASONS, resolveRunRunner } from './run-runner.ts';

export type RunWhere = 'my-device' | `device:${string}`;

export const RUN_WHERE_RE = /^(my-device|device:[A-Za-z0-9_-]{1,80})$/;

export const runWhereSchema = z
  .string()
  .trim()
  .regex(RUN_WHERE_RE)
  .transform((v) => v as RunWhere)
  .nullable();

export function runWhereChoice(runWhere: string | null | undefined): RunWhere {
  const v = runWhere?.trim() ?? '';
  return RUN_WHERE_RE.test(v) ? (v as RunWhere) : 'my-device';
}

export function runWhereDeviceId(runWhere: string | null | undefined): Id | null {
  const v = runWhereChoice(runWhere);
  return v.startsWith('device:') ? v.slice('device:'.length) : null;
}

export function isUnattendedProvenance(p: RunProvenance | null | undefined): boolean {
  if (!p) return false;
  if (p.kind === 'schedule' || p.kind === 'webhook' || p.kind === 'event') return true;
  return !p.onBehalfOfOwner;
}

export type RunnerHold =
  | {
      state: 'waiting';
      deviceId: Id;
      anyDevice: boolean;
      deadline: IsoDate;
      coalesced?: number;
    }
  | { state: 'blocked'; reason: RunnerHoldBlockReason; deviceId?: Id | null };

export type RunnerHoldBlockReason = RunRunnerBlockReason | 'timeout';

export const RUNNER_HOLD_BLOCK_REASONS = [...RUN_RUNNER_BLOCK_REASONS, 'timeout'] as const satisfies readonly RunnerHoldBlockReason[];

export const runnerHoldSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('waiting'),
    deviceId: z.string().min(1).max(80),
    anyDevice: z.boolean(),
    deadline: z.iso.datetime({ offset: true }),
    coalesced: z.number().int().min(0).optional(),
  }),
  z.object({ state: z.literal('blocked'), reason: z.enum(RUNNER_HOLD_BLOCK_REASONS), deviceId: z.string().max(80).nullable().optional() }),
]) satisfies z.ZodType<RunnerHold>;

export function parseRunnerHold(raw: unknown): RunnerHold | null {
  const parsed = runnerHoldSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export type RunDeviceHold = RunnerHold['state'];

export function runDeviceHold(status: WorkflowRunStatus, steps: readonly { nodeId: string; attempt: number; status: WorkflowStepStatus; output: JsonObject | null }[]): RunDeviceHold | null {
  if (status !== 'blocked') return null;
  const latest = new Map<string, (typeof steps)[number]>();
  for (const s of steps) {
    const seen = latest.get(s.nodeId);
    if (!seen || s.attempt >= seen.attempt) latest.set(s.nodeId, s);
  }
  const open = [...latest.values()].filter((s) => s.status === 'blocked' || s.status === 'needs_review');
  if (!open.length) return null;
  const holds = open.map((s) => (s.status === 'blocked' ? parseRunnerHold(s.output?.['runnerHold']) : null));
  if (holds.some((h) => !h)) return null;
  return holds.some((h) => h!.state === 'waiting') ? 'waiting' : 'blocked';
}

export function describeRunnerHold(hold: RunnerHold): string {
  if (hold.state === 'waiting') {
    return hold.anyDevice ? `Waiting for an online device of the author (until ${hold.deadline})` : `Waiting for the author's chosen device to come online (until ${hold.deadline})`;
  }
  switch (hold.reason) {
    case 'no_device':
      return 'The author has no device to run it on: add a device or hand it off';
    case 'device_unavailable':
      return 'The chosen device is not the author\'s device (any more): choose another one in "Where to run" or hand it off';
    case 'needs_sandbox':
      return "Automatic starts run only on a device with a working sandbox; none of the author's devices has one";
    case 'needs_network_restriction':
      return 'Automatic starts run only on a device that restricts the network; update the Hive5 app on the device';
    case 'server_disabled':
      return 'The server does not run agents: choose a device in "Where to run"';
    case 'invalid_choice':
      return 'The "Where to run" setting is not valid: choose a device again';
    case 'timeout':
      return 'No device of the author came online within 24 hours: hand it off or start it again';
  }
}

export type UnattendedRunner = { kind: 'run'; runnerTarget: string } | { kind: 'hold'; hold: RunnerHold };

export function unattendedRunnerOf(input: {
  payerUserId: Id;
  runWhere: string | null | undefined;
  devices: readonly RunRunnerDevice[] | null;
  preferredDeviceId?: Id | null;
  serverMode?: RunRunnerServerMode | null;
  now?: Date;
}): UnattendedRunner {
  const res = resolveRunRunner({
    payerUserId: input.payerUserId,
    choice: runWhereChoice(input.runWhere),
    preferredDeviceId: input.preferredDeviceId ?? null,
    devices: input.devices ?? [],
    start: 'unattended',
    queue: 'workflow',
    serverMode: input.serverMode ?? null,
    ...(input.now ? { now: input.now } : {}),
  });
  switch (res.kind) {
    case 'device':
      return { kind: 'run', runnerTarget: `device:${res.deviceId}` };
    case 'server':
      return { kind: 'run', runnerTarget: 'server' };
    case 'wait':
      return { kind: 'hold', hold: { state: 'waiting', deviceId: res.deviceId, anyDevice: res.anyDevice, deadline: res.deadline } };
    case 'blocked':
      return { kind: 'hold', hold: { state: 'blocked', reason: res.reason, deviceId: runWhereDeviceId(input.runWhere) } };
  }
}

export function expiredRunnerHold(hold: RunnerHold | null, now: Date = new Date()): RunnerHold | null {
  if (!hold || hold.state !== 'waiting') return null;
  return new Date(hold.deadline).getTime() <= now.getTime() ? { state: 'blocked', reason: 'timeout', deviceId: hold.deviceId } : null;
}
