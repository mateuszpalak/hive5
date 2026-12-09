import type { DevicesResponse } from '@hive/contracts';
import { api, type ModuleProvides, type OnboardingFactContext, type OnboardingFactSources } from '@/shell';
import { AddDeviceCard, NoDeviceHint, ownDevices } from './AddDevice';
import { RunnerField, RunnerSelect, RunWhereField, useRunnerDeviceList } from './RunnerSelect';

/**
 * PLQ-635 (PLQ-624): what the runners module provides to the shell and other modules
 * (`WebModule.provides`, the same names from '@/shell') and the onboarding fact it reads.
 */
export const runnersProvides: Partial<ModuleProvides> = {
  useRunnerDevices: useRunnerDeviceList,
  RunnerSelect,
  RunnerField,
  RunWhereField,
  NoDeviceHint,
  AddDeviceCard,
};

/** D76: how many devices of my own I have (null when the server does not answer). */
async function devices({ userId }: OnboardingFactContext): Promise<number | null> {
  try {
    return ownDevices((await api.get<DevicesResponse>('/api/runners/devices')).devices, userId).length;
  } catch {
    return null;
  }
}

export const runnersOnboardingFacts: Partial<OnboardingFactSources> = { devices };
