import { describe, expect, it } from 'vitest';
import type { ProviderDeviceLogin } from '@hive/contracts';
import { accountShownFor, deviceAccounts } from './device-accounts';

const dev = (deviceId: string, email: string | undefined, loggedIn: boolean | null = true): ProviderDeviceLogin => ({
  deviceId,
  name: `Device ${deviceId}`,
  online: true,
  loggedIn,
  ...(email ? { account: { email } } : {}),
  checkedAt: null,
});

describe('deviceAccounts (PLQ-620, D85)', () => {
  it('groups devices by account, case ignored, in the devices order', () => {
    const accounts = deviceAccounts([dev('a', 'Ala@Work.example'), dev('b', 'ala@home.example'), dev('c', 'ala@work.example ')]);
    expect(accounts.map((a) => [a.email, a.devices.map((d) => d.deviceId)])).toEqual([
      ['Ala@Work.example', ['a', 'c']],
      ['ala@home.example', ['b']],
    ]);
  });

  it('leaves out signed-out devices and devices that reported no address', () => {
    expect(deviceAccounts([dev('a', 'x@example.com', false), dev('b', undefined), dev('c', 'y@example.com', null)])).toEqual([]);
  });

  it('names the paying account only when there is more than one', () => {
    const one = deviceAccounts([dev('a', 'x@example.com'), dev('b', 'X@example.com')]);
    expect(accountShownFor(one, 'a')).toBeUndefined();
    const two = deviceAccounts([dev('a', 'x@example.com'), dev('b', 'y@example.com')]);
    expect(accountShownFor(two, 'b')).toBe('y@example.com');
    expect(accountShownFor(two, 'gone')).toBeUndefined();
    expect(accountShownFor(two, undefined)).toBeUndefined();
  });
});
