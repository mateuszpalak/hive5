import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';
import { parseRunnerTarget, type DeviceSandboxKind } from './runners.ts';

/**
 * PLQ-568 / PLQ-570 (D60): which runner executes a run. The companion of `resolveRunPayer`
 * (payer.ts): the payer is decided first, then this function picks the payer's runner. It is the
 * one place that decides it; the server only gathers the inputs (the payer's devices with their
 * online state and sandbox, the run's choice, the person's preferred device) and acts on the
 * result. Pure: no I/O, the clock comes in as `now`.
 *
 * Rules (owner decisions on PLQ-568, recorded as D60):
 *
 * | rule | what                                                                                     |
 * |------|------------------------------------------------------------------------------------------|
 * | c1   | a device runs only runs its owner pays for; shared devices of other people never count   |
 * | d3   | an explicit choice (`device:<id>` / `my-device` / `server`) overrides the person's setting |
 * | d1   | otherwise the person's preferred device when it is online, then any own online device    |
 * | b2   | unattended starts (schedule, webhook, event) use the runner the author chose in the      |
 * |      | workflow / automation settings: the caller passes it as `choice` (default: any own one)  |
 * | b1   | unattended starts run only on a runner with a working OS sandbox and the network         |
 * |      | restriction (egress proxy); never without them                                           |
 * | a1   | no usable runner online: wait with a deadline (chat 30 min, workflows 24 h), "Hand off…"  |
 * |      | offered right away; no device at all (or none that may run it): blocked at once          |
 * | h2   | `server` only while the transitional server mode is on; never a silent fallback otherwise |
 *
 * There is never a silent move to another person's device (D9) or to the server when the server
 * mode is off. The agent's own `runnerTarget` is not an input: an agent names requirements, not a
 * device (D60, d1).
 *
 * A device that is offline reports no sandbox status and no features, so its sandbox and network
 * restriction are unknown: for an unattended run such a device is a candidate to wait for (only
 * the stored sandbox switch can rule it out), and the server calls this function again when the
 * device comes online, before dispatching.
 */

/** How long a run waits for a runner (a1): chat and other interactive runs, workflows and automations. */
export const RUN_RUNNER_WAIT_MS = {
  chat: 30 * 60_000,
  workflow: 24 * 60 * 60_000,
} as const;

/** Which wait deadline applies (a1): `chat` for interactive runs, `workflow` for workflow steps and automations. */
export type RunRunnerQueue = keyof typeof RUN_RUNNER_WAIT_MS;

/** Who started the run: a person (`attended`) or a schedule, webhook or event (`unattended`, b1). */
export type RunStartMode = 'attended' | 'unattended';

/** One device the server knows for the payer (other people's devices may be passed; they are ignored, c1). */
export interface RunRunnerDevice {
  id: Id;
  ownerId: Id;
  online: boolean;
  /** the owner confirmed the device as theirs (`Device.myDevice !== false`); unconfirmed ones are only used when chosen explicitly */
  myDevice: boolean;
  /** the owner's sandbox switch (`Device.sandbox.enabled`, D53; on by default), known offline too */
  sandboxEnabled: boolean;
  /** the sandbox the device reported on connect (`Device.sandboxStatus.kind`); null = offline or a runner that does not say */
  sandboxKind: DeviceSandboxKind | null;
  /** the device enforces the network restriction (runner feature `egress_proxy`); null = unknown (offline) */
  networkRestriction: boolean | null;
}

/** The transitional server mode (h2): null = off. When on, what the server runtime offers. */
export interface RunRunnerServerMode {
  /** the server runtime runs sessions in an OS sandbox */
  sandbox: boolean;
  /** the server runtime enforces the network restriction */
  networkRestriction: boolean;
}

export interface ResolveRunRunnerInput {
  /** `resolveRunPayer(...).userId`: whose devices may run it (c1) */
  payerUserId: Id;
  /**
   * The explicit choice (d3): the run's option or context, or for an unattended start the runner
   * the author chose in the workflow / automation settings (b2). A `RunnerTarget` string; null or
   * empty = no choice (the person's setting decides, d1).
   */
  choice: string | null | undefined;
  /** the payer's preferred device (d1); null = none */
  preferredDeviceId: Id | null | undefined;
  /** the devices the server knows for the payer, most recently seen first (the order breaks ties) */
  devices: readonly RunRunnerDevice[];
  start: RunStartMode;
  queue: RunRunnerQueue;
  /** h2: the transitional server mode; null / undefined = off (the default) */
  serverMode?: RunRunnerServerMode | null;
  now?: Date;
}

/** Why a device was picked. */
export type RunRunnerPick = 'chosen' | 'preferred' | 'any_online';

/** Why the run cannot run anywhere (a1: offer "Hand off…", and "Add a device" for `no_device`). */
export type RunRunnerBlockReason =
  /** the payer has no device at all (none they confirmed as theirs) */
  | 'no_device'
  /** the chosen device does not exist or is not the payer's (c1) */
  | 'device_unavailable'
  /** unattended start: no runner of the payer has a working OS sandbox (b1) */
  | 'needs_sandbox'
  /** unattended start: no runner of the payer enforces the network restriction (b1) */
  | 'needs_network_restriction'
  /** `server` was chosen but the transitional server mode is off (h2) */
  | 'server_disabled'
  /** the choice is not a runner target */
  | 'invalid_choice';

export const RUN_RUNNER_BLOCK_REASONS = [
  'no_device',
  'device_unavailable',
  'needs_sandbox',
  'needs_network_restriction',
  'server_disabled',
  'invalid_choice',
] as const satisfies readonly RunRunnerBlockReason[];

export type RunRunnerResolution =
  | { kind: 'device'; deviceId: Id; pick: RunRunnerPick }
  | { kind: 'server'; pick: 'chosen' | 'server_mode' }
  | {
      kind: 'wait';
      /** the device the run waits for: the chosen one, else the preferred one, else the most recently seen own one */
      deviceId: Id;
      /** true when any own device that comes online may take the run (no specific device was chosen) */
      anyDevice: boolean;
      queue: RunRunnerQueue;
      /** after this the run is blocked with "Hand off…" (a1) */
      deadline: IsoDate;
    }
  | { kind: 'blocked'; reason: RunRunnerBlockReason };

/** Wire shape of a resolution (run status, API responses). */
export const runRunnerResolutionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('device'), deviceId: z.string().min(1).max(80), pick: z.enum(['chosen', 'preferred', 'any_online']) }),
  z.object({ kind: z.literal('server'), pick: z.enum(['chosen', 'server_mode']) }),
  z.object({
    kind: z.literal('wait'),
    deviceId: z.string().min(1).max(80),
    anyDevice: z.boolean(),
    queue: z.enum(['chat', 'workflow']),
    deadline: z.iso.datetime({ offset: true }),
  }),
  z.object({ kind: z.literal('blocked'), reason: z.enum(RUN_RUNNER_BLOCK_REASONS) }),
]) satisfies z.ZodType<RunRunnerResolution>;

/** What stops a device from taking an unattended run now; `unknown` = offline, decided when it connects. */
type Fitness = 'ok' | 'unknown' | 'needs_sandbox' | 'needs_network_restriction';

function fitness(d: RunRunnerDevice, start: RunStartMode): Fitness {
  if (start === 'attended') return 'ok';
  // b1: the owner's switch is known offline too; the reported sandbox and features only online
  if (!d.sandboxEnabled) return 'needs_sandbox';
  if (!d.online) return 'unknown';
  if (d.sandboxKind === null || d.sandboxKind === 'none') return 'needs_sandbox';
  if (d.networkRestriction !== true) return 'needs_network_restriction';
  return 'ok';
}

/** The block reason when every device was ruled out (the sandbox first: it is the bigger gap). */
function unfitReason(fits: readonly Fitness[]): RunRunnerBlockReason {
  return fits.includes('needs_sandbox') ? 'needs_sandbox' : 'needs_network_restriction';
}

/** Which runner executes a run (D60): see the table at the top of this file. */
export function resolveRunRunner(input: ResolveRunRunnerInput): RunRunnerResolution {
  const { payerUserId, start, queue } = input;
  const now = input.now ?? new Date();
  const wait = (deviceId: Id, anyDevice: boolean): RunRunnerResolution => ({
    kind: 'wait',
    deviceId,
    anyDevice,
    queue,
    deadline: new Date(now.getTime() + RUN_RUNNER_WAIT_MS[queue]).toISOString(),
  });
  const serverMode = input.serverMode ?? null;
  const serverFits = (): Fitness => {
    if (!serverMode || start === 'attended') return 'ok';
    if (!serverMode.sandbox) return 'needs_sandbox';
    return serverMode.networkRestriction ? 'ok' : 'needs_network_restriction';
  };

  // c1: only the payer's own devices count
  const own = input.devices.filter((d) => d.ownerId === payerUserId);

  const raw = input.choice?.trim() ?? '';
  const target = raw ? parseRunnerTarget(raw) : { kind: 'my-device' as const };
  if (!target) return { kind: 'blocked', reason: 'invalid_choice' };

  // d3 / h2: the server only while the transitional mode is on
  if (target.kind === 'server') {
    if (!serverMode) return { kind: 'blocked', reason: 'server_disabled' };
    const fit = serverFits();
    return fit === 'ok' ? { kind: 'server', pick: 'chosen' } : { kind: 'blocked', reason: unfitReason([fit]) };
  }

  // d3: one specific device of the payer
  if (target.kind === 'device') {
    const d = own.find((x) => x.id === target.deviceId);
    if (!d) return { kind: 'blocked', reason: 'device_unavailable' };
    const fit = fitness(d, start);
    if (fit === 'needs_sandbox' || fit === 'needs_network_restriction') return { kind: 'blocked', reason: fit };
    return d.online ? { kind: 'device', deviceId: d.id, pick: 'chosen' } : wait(d.id, false);
  }

  // d1: the preferred device when online, then any own online device (confirmed ones only)
  const mine = own.filter((d) => d.myDevice);
  const fits = new Map(mine.map((d) => [d.id, fitness(d, start)]));
  const usable = mine.filter((d) => fits.get(d.id) === 'ok' || fits.get(d.id) === 'unknown');
  const preferred = input.preferredDeviceId ? usable.find((d) => d.id === input.preferredDeviceId) : undefined;
  if (preferred?.online) return { kind: 'device', deviceId: preferred.id, pick: 'preferred' };
  const online = usable.find((d) => d.online);
  if (online) return { kind: 'device', deviceId: online.id, pick: 'any_online' };

  // h2: the transitional server mode takes the run before it waits for a device
  if (serverMode && serverFits() === 'ok') return { kind: 'server', pick: 'server_mode' };

  // a1: wait for an own device that may come online, else blocked at once
  const waitFor = preferred ?? usable[0];
  if (waitFor) return wait(waitFor.id, true);
  if (mine.length === 0) return { kind: 'blocked', reason: 'no_device' };
  return { kind: 'blocked', reason: unfitReason([...fits.values()]) };
}
