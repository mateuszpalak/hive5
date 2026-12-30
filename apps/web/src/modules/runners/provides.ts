import { devicesResponseSchema } from '@hive/contracts';
import { api, type ModuleProvides, type OnboardingFactContext, type OnboardingFactSources } from '@/shell';
import { NoDeviceHint, ownDevices } from './AddDevice';
import { useDeviceSetup } from './DeviceSetup';
import { RunnerField, RunnerSelect, RunWhereField, useRunnerDeviceList } from './RunnerSelect';

export const runnersProvides: Partial<ModuleProvides> = {
  useRunnerDevices: useRunnerDeviceList,
  RunnerSelect,
  RunnerField,
  RunWhereField,
  NoDeviceHint,
  useDeviceSetup,
};

async function devices({ userId }: OnboardingFactContext): Promise<number | null> {
  try {
    return ownDevices((await api.get('/api/runners/devices', devicesResponseSchema)).devices, userId).length;
  } catch {
    return null;
  }
}

export const runnersOnboardingFacts: Partial<OnboardingFactSources> = { devices };
