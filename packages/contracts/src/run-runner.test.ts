import { describe, expect, it } from 'vitest';
import { RUN_RUNNER_WAIT_MS, resolveRunRunner, runRunnerResolutionSchema, type ResolveRunRunnerInput, type RunRunnerDevice, type RunRunnerResolution } from './run-runner.ts';
import * as contracts from './index.ts';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const PAYER = 'payer-1';
const OTHER = 'other-2';

/** an online device of the payer with a working sandbox and the network restriction */
const dev = (id: string, over: Partial<RunRunnerDevice> = {}): RunRunnerDevice => ({
  id,
  ownerId: PAYER,
  online: true,
  myDevice: true,
  sandboxEnabled: true,
  sandboxKind: 'bwrap',
  networkRestriction: true,
  ...over,
});
const offline = (id: string, over: Partial<RunRunnerDevice> = {}) => dev(id, { online: false, sandboxKind: null, networkRestriction: null, ...over });

const resolve = (over: Partial<ResolveRunRunnerInput>): RunRunnerResolution =>
  resolveRunRunner({ payerUserId: PAYER, choice: null, preferredDeviceId: null, devices: [], start: 'attended', queue: 'chat', now: NOW, ...over });

const waitUntil = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

describe('resolveRunRunner: device choice (d1, d3)', () => {
  it('picks the preferred device when it is online', () => {
    expect(resolve({ preferredDeviceId: 'b', devices: [dev('a'), dev('b')] })).toEqual({ kind: 'device', deviceId: 'b', pick: 'preferred' });
  });

  it('falls back to any own online device when the preferred one is offline, in the given order', () => {
    expect(resolve({ preferredDeviceId: 'a', devices: [offline('a'), offline('b'), dev('c'), dev('d')] })).toEqual({
      kind: 'device',
      deviceId: 'c',
      pick: 'any_online',
    });
  });

  it('treats no choice, an empty choice and `my-device` the same', () => {
    const devices = [offline('a'), dev('b')];
    const expected = { kind: 'device', deviceId: 'b', pick: 'any_online' };
    expect(resolve({ devices, choice: null })).toEqual(expected);
    expect(resolve({ devices, choice: undefined })).toEqual(expected);
    expect(resolve({ devices, choice: '  ' })).toEqual(expected);
    expect(resolve({ devices, choice: 'my-device' })).toEqual(expected);
  });

  it('ignores a preferred device that is not the payer’s', () => {
    expect(resolve({ preferredDeviceId: 'x', devices: [dev('x', { ownerId: OTHER }), dev('a')] })).toEqual({ kind: 'device', deviceId: 'a', pick: 'any_online' });
  });

  it('an explicit device overrides the preferred device (d3)', () => {
    expect(resolve({ choice: 'device:a', preferredDeviceId: 'b', devices: [dev('a'), dev('b')] })).toEqual({ kind: 'device', deviceId: 'a', pick: 'chosen' });
  });

  it('an explicit device may be one the owner has not confirmed yet', () => {
    expect(resolve({ choice: 'device:a', devices: [dev('a', { myDevice: false })] })).toEqual({ kind: 'device', deviceId: 'a', pick: 'chosen' });
  });

  it('`my-device` uses only devices the owner confirmed as theirs', () => {
    expect(resolve({ devices: [dev('a', { myDevice: false })] })).toEqual({ kind: 'blocked', reason: 'no_device' });
    expect(resolve({ preferredDeviceId: 'a', devices: [dev('a', { myDevice: false }), dev('b')] })).toEqual({ kind: 'device', deviceId: 'b', pick: 'any_online' });
  });

  it('an explicit offline device waits for that device only', () => {
    expect(resolve({ choice: 'device:a', devices: [offline('a'), dev('b')] })).toEqual({
      kind: 'wait',
      deviceId: 'a',
      anyDevice: false,
      queue: 'chat',
      deadline: waitUntil(RUN_RUNNER_WAIT_MS.chat),
    });
  });

  it('rejects a choice that is not a runner target', () => {
    expect(resolve({ choice: 'device:', devices: [dev('a')] })).toEqual({ kind: 'blocked', reason: 'invalid_choice' });
    expect(resolve({ choice: 'laptop', devices: [dev('a')] })).toEqual({ kind: 'blocked', reason: 'invalid_choice' });
    expect(resolve({ choice: 'device:../etc', devices: [dev('a')] })).toEqual({ kind: 'blocked', reason: 'invalid_choice' });
  });
});

describe('resolveRunRunner: a device runs only its owner’s runs (c1)', () => {
  it('never picks another person’s device, even shared and online', () => {
    expect(resolve({ devices: [dev('x', { ownerId: OTHER })] })).toEqual({ kind: 'blocked', reason: 'no_device' });
  });

  it('an explicit choice of another person’s device is refused', () => {
    expect(resolve({ choice: 'device:x', devices: [dev('x', { ownerId: OTHER }), dev('a')] })).toEqual({ kind: 'blocked', reason: 'device_unavailable' });
  });

  it('an explicit choice of an unknown device is refused', () => {
    expect(resolve({ choice: 'device:gone', devices: [dev('a')] })).toEqual({ kind: 'blocked', reason: 'device_unavailable' });
  });

  it('does not wait for another person’s offline device', () => {
    expect(resolve({ devices: [offline('x', { ownerId: OTHER }), offline('a')] })).toMatchObject({ kind: 'wait', deviceId: 'a' });
  });
});

describe('resolveRunRunner: no online device (a1)', () => {
  it('waits 30 minutes in chat, for any own device, naming the preferred one', () => {
    expect(resolve({ preferredDeviceId: 'b', devices: [offline('a'), offline('b')] })).toEqual({
      kind: 'wait',
      deviceId: 'b',
      anyDevice: true,
      queue: 'chat',
      deadline: '2026-12-03T10:30:00.000Z',
    });
  });

  it('waits 24 hours in workflows, naming the most recently seen device without a preference', () => {
    expect(resolve({ queue: 'workflow', devices: [offline('a'), offline('b')] })).toEqual({
      kind: 'wait',
      deviceId: 'a',
      anyDevice: true,
      queue: 'workflow',
      deadline: '2026-12-04T10:00:00.000Z',
    });
  });

  it('is blocked at once when the payer has no device at all', () => {
    expect(resolve({ devices: [] })).toEqual({ kind: 'blocked', reason: 'no_device' });
    expect(resolve({ queue: 'workflow', start: 'unattended', devices: [] })).toEqual({ kind: 'blocked', reason: 'no_device' });
  });

  it('uses the clock when `now` is not given', () => {
    const before = Date.now();
    const r = resolveRunRunner({ payerUserId: PAYER, choice: null, preferredDeviceId: null, devices: [offline('a')], start: 'attended', queue: 'chat' });
    if (r.kind !== 'wait') throw new Error(r.kind);
    const deadline = new Date(r.deadline).getTime();
    expect(deadline).toBeGreaterThanOrEqual(before + RUN_RUNNER_WAIT_MS.chat);
    expect(deadline).toBeLessThanOrEqual(Date.now() + RUN_RUNNER_WAIT_MS.chat);
  });
});

describe('resolveRunRunner: unattended starts need a sandbox and the network restriction (b1, b2)', () => {
  const unattended = { start: 'unattended' as const, queue: 'workflow' as const };

  it('runs on the author’s chosen device when it is fit (b2)', () => {
    expect(resolve({ ...unattended, choice: 'device:vps', devices: [dev('laptop'), dev('vps')] })).toEqual({ kind: 'device', deviceId: 'vps', pick: 'chosen' });
  });

  it('skips online devices without a working sandbox and picks a fit one', () => {
    const devices = [dev('a', { sandboxKind: 'none' }), dev('b', { sandboxKind: null }), dev('c', { sandboxEnabled: false }), dev('d', { sandboxKind: 'seatbelt' })];
    expect(resolve({ ...unattended, devices })).toEqual({ kind: 'device', deviceId: 'd', pick: 'any_online' });
  });

  it('skips a preferred device without the network restriction', () => {
    expect(resolve({ ...unattended, preferredDeviceId: 'a', devices: [dev('a', { networkRestriction: false }), dev('b')] })).toEqual({
      kind: 'device',
      deviceId: 'b',
      pick: 'any_online',
    });
  });

  it('blocks the chosen device when it lacks the sandbox or the network restriction', () => {
    expect(resolve({ ...unattended, choice: 'device:a', devices: [dev('a', { sandboxKind: 'none' })] })).toEqual({ kind: 'blocked', reason: 'needs_sandbox' });
    expect(resolve({ ...unattended, choice: 'device:a', devices: [dev('a', { sandboxEnabled: false })] })).toEqual({ kind: 'blocked', reason: 'needs_sandbox' });
    expect(resolve({ ...unattended, choice: 'device:a', devices: [dev('a', { networkRestriction: false })] })).toEqual({
      kind: 'blocked',
      reason: 'needs_network_restriction',
    });
    expect(resolve({ ...unattended, choice: 'device:a', devices: [dev('a', { networkRestriction: null })] })).toEqual({
      kind: 'blocked',
      reason: 'needs_network_restriction',
    });
  });

  it('an offline chosen device with the sandbox switched off is blocked, not waited for', () => {
    expect(resolve({ ...unattended, choice: 'device:a', devices: [offline('a', { sandboxEnabled: false })] })).toEqual({ kind: 'blocked', reason: 'needs_sandbox' });
  });

  it('waits for an offline device whose sandbox is unknown (checked again when it connects)', () => {
    expect(resolve({ ...unattended, choice: 'device:a', devices: [offline('a')] })).toEqual({
      kind: 'wait',
      deviceId: 'a',
      anyDevice: false,
      queue: 'workflow',
      deadline: waitUntil(RUN_RUNNER_WAIT_MS.workflow),
    });
    expect(resolve({ ...unattended, devices: [dev('a', { sandboxKind: 'none' }), offline('b')] })).toMatchObject({ kind: 'wait', deviceId: 'b', anyDevice: true });
  });

  it('does not wait for the preferred device when it can never run it', () => {
    expect(resolve({ ...unattended, preferredDeviceId: 'a', devices: [offline('a', { sandboxEnabled: false }), offline('b')] })).toMatchObject({
      kind: 'wait',
      deviceId: 'b',
    });
  });

  it('is blocked when every device is ruled out, naming the sandbox first', () => {
    expect(resolve({ ...unattended, devices: [dev('a', { networkRestriction: false }), dev('b', { sandboxKind: 'none' })] })).toEqual({
      kind: 'blocked',
      reason: 'needs_sandbox',
    });
    expect(resolve({ ...unattended, devices: [dev('a', { networkRestriction: false }), offline('b', { sandboxEnabled: false })] })).toEqual({
      kind: 'blocked',
      reason: 'needs_sandbox',
    });
    expect(resolve({ ...unattended, devices: [dev('a', { networkRestriction: false })] })).toEqual({ kind: 'blocked', reason: 'needs_network_restriction' });
  });

  it('attended runs do not need the sandbox or the network restriction', () => {
    const devices = [dev('a', { sandboxKind: 'none', sandboxEnabled: false, networkRestriction: false })];
    expect(resolve({ devices })).toEqual({ kind: 'device', deviceId: 'a', pick: 'any_online' });
    expect(resolve({ choice: 'device:a', devices })).toEqual({ kind: 'device', deviceId: 'a', pick: 'chosen' });
  });
});

describe('resolveRunRunner: the server only in the transitional server mode (h2)', () => {
  const unsandboxed = { sandbox: false, networkRestriction: false };
  const sandboxed = { sandbox: true, networkRestriction: true };

  it('never returns the server while the mode is off', () => {
    expect(resolve({ choice: 'server', devices: [dev('a')] })).toEqual({ kind: 'blocked', reason: 'server_disabled' });
    expect(resolve({ choice: 'server', serverMode: null })).toEqual({ kind: 'blocked', reason: 'server_disabled' });
    expect(resolve({ devices: [] })).toEqual({ kind: 'blocked', reason: 'no_device' });
    expect(resolve({ devices: [offline('a')] })).toMatchObject({ kind: 'wait' });
  });

  it('runs on the server when it is chosen and the mode is on', () => {
    expect(resolve({ choice: 'server', serverMode: unsandboxed, devices: [dev('a')] })).toEqual({ kind: 'server', pick: 'chosen' });
  });

  it('prefers an online own device, then takes the run on the server instead of waiting', () => {
    expect(resolve({ serverMode: unsandboxed, devices: [dev('a')] })).toEqual({ kind: 'device', deviceId: 'a', pick: 'any_online' });
    expect(resolve({ serverMode: unsandboxed, devices: [offline('a')] })).toEqual({ kind: 'server', pick: 'server_mode' });
    expect(resolve({ serverMode: unsandboxed, devices: [] })).toEqual({ kind: 'server', pick: 'server_mode' });
  });

  it('an explicit device is not moved to the server', () => {
    expect(resolve({ choice: 'device:a', serverMode: unsandboxed, devices: [offline('a')] })).toMatchObject({ kind: 'wait', deviceId: 'a', anyDevice: false });
  });

  it('unattended starts need the server’s sandbox and network restriction too (b1)', () => {
    const unattended = { start: 'unattended' as const, queue: 'workflow' as const };
    expect(resolve({ ...unattended, choice: 'server', serverMode: unsandboxed })).toEqual({ kind: 'blocked', reason: 'needs_sandbox' });
    expect(resolve({ ...unattended, choice: 'server', serverMode: { sandbox: true, networkRestriction: false } })).toEqual({
      kind: 'blocked',
      reason: 'needs_network_restriction',
    });
    expect(resolve({ ...unattended, choice: 'server', serverMode: sandboxed })).toEqual({ kind: 'server', pick: 'chosen' });
    expect(resolve({ ...unattended, serverMode: unsandboxed, devices: [] })).toEqual({ kind: 'blocked', reason: 'no_device' });
    expect(resolve({ ...unattended, serverMode: unsandboxed, devices: [offline('a')] })).toMatchObject({ kind: 'wait', deviceId: 'a' });
    expect(resolve({ ...unattended, serverMode: sandboxed, devices: [offline('a')] })).toEqual({ kind: 'server', pick: 'server_mode' });
  });
});

describe('runRunnerResolutionSchema', () => {
  it('accepts every result the function returns', () => {
    const results: RunRunnerResolution[] = [
      resolve({ devices: [dev('a')] }),
      resolve({ devices: [offline('a')] }),
      resolve({ devices: [] }),
      resolve({ choice: 'server', serverMode: { sandbox: false, networkRestriction: false } }),
    ];
    expect(results.map((r) => r.kind)).toEqual(['device', 'wait', 'blocked', 'server']);
    for (const r of results) expect(runRunnerResolutionSchema.parse(r)).toEqual(r);
  });

  it('rejects unknown kinds, reasons and malformed deadlines', () => {
    expect(runRunnerResolutionSchema.safeParse({ kind: 'blocked', reason: 'other' }).success).toBe(false);
    expect(runRunnerResolutionSchema.safeParse({ kind: 'server', pick: 'any_online' }).success).toBe(false);
    expect(runRunnerResolutionSchema.safeParse({ kind: 'teleport' }).success).toBe(false);
    expect(runRunnerResolutionSchema.safeParse({ kind: 'wait', deviceId: 'a', anyDevice: true, queue: 'chat', deadline: 'soon' }).success).toBe(false);
  });
});

it('is exported from the contracts index', () => {
  expect(contracts.resolveRunRunner).toBe(resolveRunRunner);
  expect(contracts.runRunnerResolutionSchema).toBe(runRunnerResolutionSchema);
});
