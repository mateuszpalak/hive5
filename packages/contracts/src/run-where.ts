import { z } from 'zod';
import type { Id, IsoDate, JsonObject, RunProvenance, WorkflowRunStatus, WorkflowStepStatus } from './domain.ts';
import type { RunRunnerBlockReason, RunRunnerDevice, RunRunnerServerMode } from './run-runner.ts';
import { RUN_RUNNER_BLOCK_REASONS, resolveRunRunner } from './run-runner.ts';

/**
 * PLQ-574 (D60, b2 with b1): "Where to run" of a workflow or an automation. Event, schedule and
 * webhook starts run on a runner of the author (the payer, D9), never on the organization server:
 *
 * - `my-device` (stored as null, the default): any online device of the author;
 * - `device:<id>`: one device the author chose (it must be theirs, c1).
 *
 * The value is the `choice` of `resolveRunRunner` (run-runner.ts) with `start: 'unattended'` and
 * `queue: 'workflow'`; that function also decides the sandbox and network requirement (b1).
 * Changing the author does not move the setting to the new author's device: a chosen device of
 * the old author no longer resolves (`device_unavailable`) until the new author picks one.
 */
export type RunWhere = 'my-device' | `device:${string}`;

export const RUN_WHERE_RE = /^(my-device|device:[A-Za-z0-9_-]{1,80})$/;

/** Stored / wire value: null = "any of my online devices". */
export const runWhereSchema = z
  .string()
  .trim()
  .regex(RUN_WHERE_RE)
  .transform((v) => v as RunWhere)
  .nullable();

/** The setting as `resolveRunRunner`'s `choice` (null = any own online device). */
export function runWhereChoice(runWhere: string | null | undefined): RunWhere {
  const v = runWhere?.trim() ?? '';
  return RUN_WHERE_RE.test(v) ? (v as RunWhere) : 'my-device';
}

/** The chosen device of a "Where to run" value, or null for "any of mine". */
export function runWhereDeviceId(runWhere: string | null | undefined): Id | null {
  const v = runWhereChoice(runWhere);
  return v.startsWith('device:') ? v.slice('device:'.length) : null;
}

/**
 * Does a run with this provenance start unattended (b1)? Event, schedule and webhook starts, and
 * any run without the owner's authority (a third person's or an agent chain's start of someone
 * else's workflow / automation): no person of the payer watches it, so it runs only on the
 * author's runner with a working sandbox and the network restriction. Runs recorded before v3
 * (no provenance) keep their behaviour (attended).
 */
export function isUnattendedProvenance(p: RunProvenance | null | undefined): boolean {
  if (!p) return false;
  if (p.kind === 'schedule' || p.kind === 'webhook' || p.kind === 'event') return true;
  return !p.onBehalfOfOwner;
}

/**
 * Where an unattended workflow step or automation run stands while it has no runner (stored on
 * the step / run, shown on its page): `waiting` for an own device until `deadline` (a1, 24 h),
 * or `blocked` (no device, no sandbox, no network restriction, a device that is not the author's,
 * or the wait ran out: `reason: 'timeout'`). "Hand off…" is offered in both states.
 */
export type RunnerHold =
  | {
      state: 'waiting';
      /** the device the run waits for (the chosen one, else the preferred / most recently seen own one) */
      deviceId: Id;
      /** any own device that comes online may take it (no specific device was chosen) */
      anyDevice: boolean;
      deadline: IsoDate;
      /** missed schedule occurrences folded into this one while it waited */
      coalesced?: number;
    }
  | { state: 'blocked'; reason: RunnerHoldBlockReason; deviceId?: Id | null };

/** `resolveRunRunner`'s block reasons plus `timeout` (no device came online before the deadline). */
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

/** Read a stored hold (null when absent or not valid). */
export function parseRunnerHold(raw: unknown): RunnerHold | null {
  const parsed = runnerHoldSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * PLQ-578 (D60, D15): a `blocked` workflow run whose only open steps wait for, or have no, device of
 * the author is not waiting for a person: the run-level chip must not be amber. `waiting` when any of
 * those steps still waits for a device, `blocked` when all of them are blocked; null when the run is
 * not blocked or any open step (a gate, a review, a payer block) waits for a person. Only the latest
 * attempt of each node counts.
 */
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

/** English sentence for logs and errors (the UI uses its own translated texts). */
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

/** Where an unattended start goes: a runner target for `runAgent`, or a hold (wait / blocked). */
export type UnattendedRunner = { kind: 'run'; runnerTarget: string } | { kind: 'hold'; hold: RunnerHold };

/**
 * b2 with b1: the runner of an unattended start, from the author's "Where to run" and the author's
 * devices (`RunnersService.runRunnerDevices`; null = the runners module is not there). The rule
 * itself is `resolveRunRunner` (start `unattended`, queue `workflow`: 24 h); this only maps its
 * result to what workflows and automations store.
 */
export function unattendedRunnerOf(input: {
  payerUserId: Id;
  runWhere: string | null | undefined;
  devices: readonly RunRunnerDevice[] | null;
  /** the author's preferred device (d1, `RunnersService.preferredDeviceOf`, PLQ-573); null = none */
  preferredDeviceId?: Id | null;
  serverMode?: RunRunnerServerMode | null;
  now?: Date;
}): UnattendedRunner {
  const res = resolveRunRunner({
    payerUserId: input.payerUserId,
    choice: runWhereChoice(input.runWhere),
    // "any of mine": the author's preferred device first (d1), then any of their online devices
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

/** A waiting hold whose deadline passed becomes `blocked` with `timeout` (a1). */
export function expiredRunnerHold(hold: RunnerHold | null, now: Date = new Date()): RunnerHold | null {
  if (!hold || hold.state !== 'waiting') return null;
  return new Date(hold.deadline).getTime() <= now.getTime() ? { state: 'blocked', reason: 'timeout', deviceId: hold.deviceId } : null;
}
