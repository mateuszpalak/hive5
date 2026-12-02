import { describe, expect, it } from 'vitest';
import type { Device } from '@hive/contracts';
import { describeRunLocation, serverRunSandbox } from './RunWhere';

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
