import type { JsonObject, WorkflowStepStatus } from './domain.ts';
import { describe, expect, it } from 'vitest';
import type { RunRunnerDevice } from './run-runner.ts';
import { expiredRunnerHold, isUnattendedProvenance, parseRunnerHold, runDeviceHold, runWhereChoice, runWhereDeviceId, runWhereSchema, unattendedRunnerOf } from './run-where.ts';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const AUTHOR = 'author-1';
const dev = (id: string, over: Partial<RunRunnerDevice> = {}): RunRunnerDevice => ({
  id,
  ownerId: AUTHOR,
  online: true,
  myDevice: true,
  sandboxEnabled: true,
  sandboxKind: 'bwrap',
  networkRestriction: true,
  ...over,
});

describe('"Where to run" (PLQ-574, D60 b2)', () => {
  it('parses the setting: null / my-device = any own device, device:<id> = one device', () => {
    expect(runWhereSchema.parse(null)).toBeNull();
    expect(runWhereSchema.parse(' device:abc-1 ')).toBe('device:abc-1');
    expect(runWhereSchema.safeParse('server').success).toBe(false);
    expect(runWhereSchema.safeParse('device:../x').success).toBe(false);
    expect(runWhereChoice(null)).toBe('my-device');
    expect(runWhereChoice('server')).toBe('my-device');
    expect(runWhereDeviceId('device:d1')).toBe('d1');
    expect(runWhereDeviceId(null)).toBeNull();
  });

  it('unattended = schedule, webhook, event, or no owner authority; legacy runs without provenance stay attended', () => {
    expect(isUnattendedProvenance({ kind: 'schedule', onBehalfOfOwner: true })).toBe(true);
    expect(isUnattendedProvenance({ kind: 'webhook', onBehalfOfOwner: false })).toBe(true);
    expect(isUnattendedProvenance({ kind: 'event', onBehalfOfOwner: false })).toBe(true);
    expect(isUnattendedProvenance({ kind: 'user', actorId: 'x', onBehalfOfOwner: false })).toBe(true);
    expect(isUnattendedProvenance({ kind: 'user', actorId: 'x', onBehalfOfOwner: true })).toBe(false);
    expect(isUnattendedProvenance(null)).toBe(false);
  });

  it('maps resolveRunRunner: a fitting device runs it, the server never does (b1), otherwise a hold', () => {
    const base = { payerUserId: AUTHOR, runWhere: null, now: NOW };
    expect(unattendedRunnerOf({ ...base, devices: [dev('d1')] })).toEqual({ kind: 'run', runnerTarget: 'device:d1' });
    // the transitional server mode has no sandbox nor network restriction: never for unattended starts
    expect(unattendedRunnerOf({ ...base, devices: [], serverMode: { sandbox: false, networkRestriction: false } })).toEqual({
      kind: 'hold',
      hold: { state: 'blocked', reason: 'no_device', deviceId: null },
    });
    expect(unattendedRunnerOf({ ...base, runWhere: 'my-device', devices: [dev('d1', { sandboxKind: 'none' })], serverMode: { sandbox: false, networkRestriction: false } })).toMatchObject({
      hold: { state: 'blocked', reason: 'needs_sandbox' },
    });
    expect(unattendedRunnerOf({ ...base, devices: null })).toEqual({ kind: 'hold', hold: { state: 'blocked', reason: 'no_device', deviceId: null } });
    expect(unattendedRunnerOf({ ...base, devices: [dev('d1', { sandboxKind: 'none' })] })).toMatchObject({ hold: { state: 'blocked', reason: 'needs_sandbox' } });
    expect(unattendedRunnerOf({ ...base, devices: [dev('d1', { networkRestriction: false })] })).toMatchObject({ hold: { state: 'blocked', reason: 'needs_network_restriction' } });
    const waiting = unattendedRunnerOf({ ...base, devices: [dev('d1', { online: false, sandboxKind: null, networkRestriction: null })] });
    expect(waiting).toEqual({ kind: 'hold', hold: { state: 'waiting', deviceId: 'd1', anyDevice: true, deadline: '2026-12-04T10:00:00.000Z' } });
    // a chosen device of somebody else (e.g. after the author changed) is never used (c1)
    expect(unattendedRunnerOf({ ...base, runWhere: 'device:d9', devices: [dev('d1'), dev('d9', { ownerId: 'someone' })] })).toEqual({
      kind: 'hold',
      hold: { state: 'blocked', reason: 'device_unavailable', deviceId: 'd9' },
    });
  });

  it('a wait past its deadline is blocked with timeout; stored holds round-trip', () => {
    const hold = { state: 'waiting' as const, deviceId: 'd1', anyDevice: true, deadline: '2026-12-04T10:00:00.000Z', coalesced: 2 };
    expect(parseRunnerHold(hold)).toEqual(hold);
    expect(parseRunnerHold({ state: 'blocked', reason: 'nope' })).toBeNull();
    expect(expiredRunnerHold(hold, NOW)).toBeNull();
    expect(expiredRunnerHold(hold, new Date('2026-12-04T10:00:00.000Z'))).toEqual({ state: 'blocked', reason: 'timeout', deviceId: 'd1' });
    expect(expiredRunnerHold({ state: 'blocked', reason: 'no_device' }, NOW)).toBeNull();
  });

  it('"any of mine" takes the author\'s preferred device first (d1, PLQ-573)', () => {
    const base = { payerUserId: AUTHOR, runWhere: null, now: NOW, devices: [dev('d1'), dev('d2')] };
    expect(unattendedRunnerOf(base)).toEqual({ kind: 'run', runnerTarget: 'device:d1' });
    expect(unattendedRunnerOf({ ...base, preferredDeviceId: 'd2' })).toEqual({ kind: 'run', runnerTarget: 'device:d2' });
    // a preferred device that cannot run it (no sandbox) is passed over
    expect(unattendedRunnerOf({ ...base, devices: [dev('d1'), dev('d2', { sandboxKind: 'none' })], preferredDeviceId: 'd2' })).toEqual({ kind: 'run', runnerTarget: 'device:d1' });
  });
});

describe('runDeviceHold (PLQ-578, D15: a run held only by a device is not amber)', () => {
  const waitHold = { state: 'waiting', deviceId: 'd1', anyDevice: true, deadline: '2026-12-04T10:00:00.000Z' };
  const step = (nodeId: string, status: WorkflowStepStatus, output: JsonObject | null = null, attempt = 1) => ({ nodeId, status, output, attempt });

  it('is waiting / blocked only when every open step is held by a device', () => {
    expect(runDeviceHold('blocked', [step('a', 'succeeded'), step('b', 'blocked', { runnerHold: waitHold })])).toBe('waiting');
    expect(runDeviceHold('blocked', [step('b', 'blocked', { runnerHold: { state: 'blocked', reason: 'no_device' } })])).toBe('blocked');
    expect(runDeviceHold('blocked', [step('b', 'blocked', { runnerHold: { state: 'blocked', reason: 'timeout' } }), step('c', 'blocked', { runnerHold: waitHold })])).toBe('waiting');
  });

  it('is null when a person is needed, the run is not blocked or the hold is an older attempt', () => {
    expect(runDeviceHold('blocked', [step('b', 'blocked', { runnerHold: waitHold }), step('gate', 'blocked')])).toBeNull();
    expect(runDeviceHold('blocked', [step('b', 'blocked', { runnerHold: waitHold }), step('r', 'needs_review')])).toBeNull();
    expect(runDeviceHold('blocked', [step('b', 'blocked', { payerBlocked: 'no_account' })])).toBeNull();
    expect(runDeviceHold('running', [step('b', 'blocked', { runnerHold: waitHold })])).toBeNull();
    expect(runDeviceHold('blocked', [])).toBeNull();
    expect(runDeviceHold('blocked', [step('b', 'blocked', { runnerHold: waitHold }, 1), step('b', 'blocked', null, 2)])).toBeNull();
  });
});
