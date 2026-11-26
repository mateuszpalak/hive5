import { describe, expect, it, vi } from 'vitest';
import type { Device, PairingPollResponse, PairingStartResponse } from '@hive/contracts';
import { describeRunLocation } from '../agents/RunWhere';
import { formatUserCode, osLabel, pairCodeFromUrl, pairThisDevice, PairingCancelled, type PairingApi } from './pairing';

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

const start: PairingStartResponse = {
  pairingId: 'p1',
  userCode: 'KQ7M-4XPD',
  verificationUrl: 'https://hive/settings?tab=devices&pair=KQ7M-4XPD',
  pollToken: 'hive_pair_x',
  intervalSeconds: 3,
  expiresAt: '2026-11-26T10:10:00Z',
};

function fakeApi(polls: PairingPollResponse[]): PairingApi & { approved: unknown[] } {
  const approved: unknown[] = [];
  return {
    approved,
    start: vi.fn(async () => start),
    approve: vi.fn(async (input) => {
      approved.push(input);
      return { device };
    }),
    poll: vi.fn(async (): Promise<PairingPollResponse> => polls.shift() ?? { status: 'pending', expiresAt: start.expiresAt }),
  };
}

describe('pairing this desktop', () => {
  it('asks the user to confirm, approves, collects the token once and activates the runner', async () => {
    const api = fakeApi([{ status: 'pending', expiresAt: start.expiresAt }, { status: 'approved', device, token: 'hive_dev_abc' }]);
    const activate = vi.fn(async () => {});
    const confirm = vi.fn(async (p: PairingStartResponse) => (p.userCode === 'KQ7M-4XPD' ? 'Mój Mac' : null));
    const result = await pairThisDevice(api, { name: 'mac.local', os: 'macOS', runnerVersion: '0.2.0', confirm, activate, sleep: async () => {} });
    expect(result).toEqual(device);
    expect(api.start).toHaveBeenCalledWith({ name: 'mac.local', os: 'macOS', runnerVersion: '0.2.0' });
    expect(api.approved).toEqual([{ userCode: 'KQ7M-4XPD', name: 'Mój Mac', useAsMyDevice: true }]);
    expect(activate).toHaveBeenCalledWith({ device, token: 'hive_dev_abc' });
    expect(api.poll).toHaveBeenCalledTimes(2);
  });

  it('stops when the user cancels and reports denied / expired pairings', async () => {
    const cancelled = fakeApi([]);
    await expect(pairThisDevice(cancelled, { name: 'x', os: 'Linux', confirm: async () => null, activate: async () => {}, sleep: async () => {} })).rejects.toBeInstanceOf(PairingCancelled);
    expect(cancelled.approve).not.toHaveBeenCalled();
    await expect(pairThisDevice(fakeApi([{ status: 'denied' }]), { name: 'x', os: 'Linux', confirm: async () => 'x', activate: async () => {}, sleep: async () => {} })).rejects.toThrow(/odrzucone/);
    await expect(pairThisDevice(fakeApi([{ status: 'expired' }]), { name: 'x', os: 'Linux', confirm: async () => 'x', activate: async () => {}, sleep: async () => {} })).rejects.toThrow(/wygasł/);
    await expect(pairThisDevice(fakeApi([]), { name: 'x', os: 'Linux', confirm: async () => 'x', activate: async () => {}, sleep: async () => {}, maxPolls: 2 })).rejects.toThrow(/nie potwierdził/);
  });

  it('parses and formats user codes', () => {
    expect(pairCodeFromUrl('?tab=devices&pair=kq7m-4xpd')).toBe('KQ7M-4XPD');
    expect(pairCodeFromUrl('?pair=bad')).toBeNull();
    expect(pairCodeFromUrl('')).toBeNull();
    expect(formatUserCode('kq7m4x')).toBe('KQ7M-4X');
    expect(formatUserCode('KQ7M 4XPD 99')).toBe('KQ7M-4XPD');
    expect(osLabel('macos')).toBe('macOS');
    expect(osLabel('windows')).toBe('Windows');
    expect(osLabel('freebsd')).toBe('freebsd');
  });
});

describe('run location', () => {
  it('describes server runs by runtime and device runs by device', () => {
    expect(describeRunLocation({ runner: 'server', context: {}, runtime: 'core' }, [])).toMatchObject({ kind: 'server', online: null });
    expect(describeRunLocation({ runner: 'server', context: {}, runtime: 'core' }, []).detail).toMatch(/Hive5 Core/);
    expect(describeRunLocation({ runner: 'server', context: {}, runtime: 'sdk' }, []).detail).toMatch(/Agent SDK/);
    expect(describeRunLocation({ runner: 'device:d1', context: { requestedRunner: 'my-device' } }, [device])).toMatchObject({ kind: 'device', label: 'Moje urządzenie: MacBook Oli', online: true });
    expect(describeRunLocation({ runner: 'device:zz', context: {} }, [device])).toMatchObject({ label: 'Urządzenie: nieznane', online: false });
  });
});
