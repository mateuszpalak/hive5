import { describe, expect, it } from 'vitest';
import type { Device } from '@hive/contracts';
import { describeRunLocation } from './RunWhere';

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
