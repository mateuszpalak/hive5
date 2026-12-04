import { describe, expect, it } from 'vitest';
import type { Device } from '@hive/contracts';
import { describeRunLocation, deviceRunSandbox, sandboxNotices, serverRunSandbox } from './RunWhere';

const device: Device = {
  id: 'd1',
  orgId: 'o1',
  ownerId: 'u1',
  ownerName: 'Ola',
  name: 'MacBook Oli',
  os: 'macOS',
  online: true,
  sharedWith: [],
  createdAt: '2026-11-26T10:00:00Z',
  lastSeenAt: null,
  revokedAt: null,
};

describe('run location', () => {
  it('describes server runs by runtime and device runs by device', () => {
    expect(describeRunLocation({ runner: 'server', context: {}, runtime: 'core' }, [])).toMatchObject({ kind: 'server', online: null });
    expect(describeRunLocation({ runner: 'server', context: {}, runtime: 'core' }, []).detail).toMatch(/Hive5 Core/);
    expect(describeRunLocation({ runner: 'server', context: {}, runtime: 'sdk' }, []).detail).toMatch(/Agent SDK/);
    expect(describeRunLocation({ runner: 'device:d1', context: { requestedRunner: 'my-device' } }, [device])).toMatchObject({ kind: 'device', label: 'Moje urządzenie: MacBook Oli', online: true });
    expect(describeRunLocation({ runner: 'device:zz', context: {} }, [device])).toMatchObject({ label: 'Urządzenie: nieznane', online: false });
  });

  it('a run no device of the payer could take is not "the server" (PLQ-577, D60)', () => {
    const error = 'You have no device to run it on. Agents run only on the devices of the person who pays for the run.';
    expect(describeRunLocation({ runner: 'my-device', context: {}, runtime: 'device', error }, [])).toMatchObject({ kind: 'device', label: 'Żadne urządzenie go nie przyjęło' });
    expect(describeRunLocation({ runner: 'server', context: {}, runtime: 'core', error: 'boom' }, [])).toMatchObject({ kind: 'server' });
  });
});

describe('sandbox of a server run (PLQ-556, D53)', () => {
  it('uses what the run recorded, then the runtime, then the server state', () => {
    expect(serverRunSandbox({ runner: 'server', runtime: 'core', sandbox: 'bwrap' }, 'none')).toBe('bwrap');
    expect(serverRunSandbox({ runner: 'server', runtime: 'core', sandbox: 'none' }, 'bwrap')).toBe('none');
    // the in-process Agent SDK never has an OS sandbox
    expect(serverRunSandbox({ runner: 'server', runtime: 'sdk', sandbox: null }, 'bwrap')).toBe('none');
    // not started yet / recorded before PLQ-556: the server's current state
    expect(serverRunSandbox({ runner: 'server', runtime: 'core', sandbox: null }, 'none')).toBe('none');
    expect(serverRunSandbox({ runner: 'server', runtime: null }, undefined)).toBeUndefined();
    // device runs: nothing to say here (PLQ-554 covers desktop runners)
    expect(serverRunSandbox({ runner: 'device:d1', runtime: 'device', sandbox: null }, 'none')).toBeUndefined();
  });
});

describe('sandbox of a run (PLQ-554, D53)', () => {
  it('a Seatbelt server run is not shown as unsandboxed', () => {
    expect(serverRunSandbox({ runner: 'server', runtime: 'core', sandbox: 'seatbelt' }, 'none')).toBe('seatbelt');
    expect(serverRunSandbox({ runner: 'server', runtime: 'core', sandbox: null }, 'seatbelt')).toBe('seatbelt');
  });

  it('device runs show what the device reported, nothing when unknown', () => {
    expect(deviceRunSandbox({ runner: 'device:d1', runtime: 'device', sandbox: 'seatbelt' })).toBe('seatbelt');
    expect(deviceRunSandbox({ runner: 'device:d1', runtime: 'device', sandbox: 'bwrap' })).toBe('bwrap');
    expect(deviceRunSandbox({ runner: 'device:d1', runtime: 'device', sandbox: 'none' })).toBe('none');
    // a device before PLQ-554 or a run that has not started: unknown
    expect(deviceRunSandbox({ runner: 'device:d1', runtime: 'device', sandbox: null })).toBeUndefined();
    expect(deviceRunSandbox({ runner: 'server', runtime: 'core', sandbox: 'bwrap' })).toBeUndefined();
  });
});

describe('device sandbox notices (PLQ-554)', () => {
  it('picks the runner notices out of the thinking lines', () => {
    const lines = [
      'Planning the change',
      'Sandbox on (Seatbelt): the agent sees the project folder and its own agent settings.',
      'Sandbox: extra paths not added: /x (does not exist on this device).',
      'Sandbox unavailable: bubblewrap (bwrap) is not installed. The agent runs without a sandbox.',
      'Sandbox off: the owner switched it off for this device.',
      'No sandbox on Windows: the agent can read and change every file your user account can.',
      'Sandboxes are fun',
    ];
    expect(sandboxNotices(lines)).toEqual(lines.slice(2, 6));
  });
});
