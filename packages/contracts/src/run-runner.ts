import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import { parseRunnerTarget } from './runner-jobs.ts';
import type { DeviceSandboxKind } from './device-sandbox.ts';

export const RUN_RUNNER_WAIT_MS = {
  chat: 30 * 60_000,
  workflow: 24 * 60 * 60_000,
} as const;

export type RunRunnerQueue = keyof typeof RUN_RUNNER_WAIT_MS;

export const RUN_SLOT_WAIT_MS = RUN_RUNNER_WAIT_MS.workflow;

export type RunRunnerWaitReason = 'offline' | 'busy';

export type RunStartMode = 'attended' | 'unattended';

export interface RunRunnerDevice {
  id: Id;
  ownerId: Id;
  online: boolean;
  myDevice: boolean;
  sandboxEnabled: boolean;
  sandboxKind: DeviceSandboxKind | null;
  networkRestriction: boolean | null;
}

export interface RunRunnerServerMode {
  sandbox: boolean;
  networkRestriction: boolean;
}

export interface ResolveRunRunnerInput {
  payerUserId: Id;
  choice: string | null | undefined;
  preferredDeviceId: Id | null | undefined;
  devices: readonly RunRunnerDevice[];
  start: RunStartMode;
  queue: RunRunnerQueue;
  serverMode?: RunRunnerServerMode | null;
  now?: Date;
}

export type RunRunnerPick = 'chosen' | 'preferred' | 'any_online';

export type RunRunnerBlockReason = 'no_device' | 'device_unavailable' | 'needs_sandbox' | 'needs_network_restriction' | 'server_disabled' | 'invalid_choice';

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
      deviceId: Id;
      anyDevice: boolean;
      queue: RunRunnerQueue;
      deadline: IsoDate;
    }
  | { kind: 'blocked'; reason: RunRunnerBlockReason };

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

type Fitness = 'ok' | 'unknown' | 'needs_sandbox' | 'needs_network_restriction';

function fitness(d: RunRunnerDevice, start: RunStartMode): Fitness {
  if (start === 'attended') return 'ok';
  if (!d.sandboxEnabled) return 'needs_sandbox';
  if (!d.online) return 'unknown';
  if (d.sandboxKind === null || d.sandboxKind === 'none') return 'needs_sandbox';
  if (d.networkRestriction !== true) return 'needs_network_restriction';
  return 'ok';
}

function unfitReason(fits: readonly Fitness[]): RunRunnerBlockReason {
  return fits.includes('needs_sandbox') ? 'needs_sandbox' : 'needs_network_restriction';
}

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

  const own = input.devices.filter((d) => d.ownerId === payerUserId);

  const raw = input.choice?.trim() ?? '';
  const target = raw ? parseRunnerTarget(raw) : { kind: 'my-device' as const };
  if (!target) return { kind: 'blocked', reason: 'invalid_choice' };

  if (target.kind === 'server') {
    if (!serverMode) return { kind: 'blocked', reason: 'server_disabled' };
    const fit = serverFits();
    return fit === 'ok' ? { kind: 'server', pick: 'chosen' } : { kind: 'blocked', reason: unfitReason([fit]) };
  }

  if (target.kind === 'device') {
    const d = own.find((x) => x.id === target.deviceId);
    if (!d) return { kind: 'blocked', reason: 'device_unavailable' };
    const fit = fitness(d, start);
    if (fit === 'needs_sandbox' || fit === 'needs_network_restriction') return { kind: 'blocked', reason: fit };
    return d.online ? { kind: 'device', deviceId: d.id, pick: 'chosen' } : wait(d.id, false);
  }

  const mine = own.filter((d) => d.myDevice);
  const fits = new Map(mine.map((d) => [d.id, fitness(d, start)]));
  const usable = mine.filter((d) => fits.get(d.id) === 'ok' || fits.get(d.id) === 'unknown');
  const preferred = input.preferredDeviceId ? usable.find((d) => d.id === input.preferredDeviceId) : undefined;
  if (preferred?.online) return { kind: 'device', deviceId: preferred.id, pick: 'preferred' };
  const online = usable.find((d) => d.online);
  if (online) return { kind: 'device', deviceId: online.id, pick: 'any_online' };

  if (serverMode && serverFits() === 'ok') return { kind: 'server', pick: 'server_mode' };

  const waitFor = preferred ?? usable[0];
  if (waitFor) return wait(waitFor.id, true);
  if (mine.length === 0) return { kind: 'blocked', reason: 'no_device' };
  return { kind: 'blocked', reason: unfitReason([...fits.values()]) };
}
