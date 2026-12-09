import type { Id, ProviderDeviceLogin } from '@hive/contracts';

/** PLQ-620 (D85): one provider account and the person's devices signed in to it */
export interface DeviceAccount {
  /** as the first device reported it */
  email: string;
  devices: ProviderDeviceLogin[];
}

const keyOf = (email: string) => email.trim().toLowerCase();

/**
 * The provider accounts the person's devices are signed in to, in the devices' order. One person may
 * use different accounts on different devices (D85); the same address in another case is one account.
 * Devices signed out or without a reported address are left out.
 */
export function deviceAccounts(devices: readonly ProviderDeviceLogin[]): DeviceAccount[] {
  const byKey = new Map<string, DeviceAccount>();
  for (const d of devices) {
    const email = d.loggedIn === true ? d.account?.email?.trim() : undefined;
    if (!email) continue;
    const account = byKey.get(keyOf(email));
    if (account) account.devices.push(d);
    else byKey.set(keyOf(email), { email, devices: [d] });
  }
  return [...byKey.values()];
}

/** the account a device pays from, only when the person has more than one (otherwise it says nothing) */
export function accountShownFor(accounts: readonly DeviceAccount[], deviceId: Id | undefined): string | undefined {
  if (!deviceId || accounts.length < 2) return undefined;
  return accounts.find((a) => a.devices.some((d) => d.deviceId === deviceId))?.email;
}
