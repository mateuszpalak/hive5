import type { Id, ProviderDeviceLogin } from '@hive/contracts';

export interface DeviceAccount {
  email: string;
  devices: ProviderDeviceLogin[];
}

const keyOf = (email: string) => email.trim().toLowerCase();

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

export function accountShownFor(accounts: readonly DeviceAccount[], deviceId: Id | undefined): string | undefined {
  if (!deviceId || accounts.length < 2) return undefined;
  return accounts.find((a) => a.devices.some((d) => d.deviceId === deviceId))?.email;
}
