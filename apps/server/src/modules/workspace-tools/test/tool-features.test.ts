import { describe, expect, it } from 'vitest';
import { EXTERNAL_WORKSPACE_SOURCES, type DeviceWorkspaceService, type ExternalWorkspaceSource, type RunnerFeature, type StoredDevice } from '@hive/contracts';
import { localView } from '../runtime.ts';

interface Case {
  features: RunnerFeature[];
  live: ExternalWorkspaceSource[];
  outdated: ExternalWorkspaceSource[];
}

const CASES: Case[] = [
  { features: [], live: [], outdated: ['orca', 'rex'] },
  { features: ['local_sessions'], live: [], outdated: ['orca', 'rex'] },
  { features: ['local_sessions', 'local_sessions_live'], live: ['herdr'], outdated: ['orca', 'rex'] },
  { features: ['local_sessions', 'local_sessions_orca', 'local_sessions_rex'], live: [], outdated: [] },
  { features: ['local_sessions', 'local_sessions_live', 'local_sessions_orca'], live: ['herdr'], outdated: ['rex'] },
  { features: ['local_sessions', 'local_sessions_live', 'local_sessions_orca_live'], live: ['herdr'], outdated: ['orca', 'rex'] },
  { features: ['local_sessions', 'local_sessions_live', 'local_sessions_orca', 'local_sessions_orca_live'], live: ['herdr', 'orca'], outdated: ['rex'] },
  { features: ['local_sessions', 'local_sessions_live', 'local_sessions_rex'], live: ['herdr', 'rex'], outdated: ['orca'] },
  { features: ['local_sessions_live', 'local_sessions_orca', 'local_sessions_orca_live', 'local_sessions_rex'], live: [], outdated: ['orca', 'rex'] },
];

const DEVICE = { id: 'd1', name: 'Laptop' } as StoredDevice;

function viewsOf(features: RunnerFeature[], online: boolean) {
  const devices = {
    isOnline: () => online,
    localSessions: () => null,
    supportsFeature: (_id: string, feature: RunnerFeature) => features.includes(feature),
  } as Partial<DeviceWorkspaceService> as DeviceWorkspaceService;
  return EXTERNAL_WORKSPACE_SOURCES.map((source) => localView(devices, DEVICE, source));
}

describe('what a device can do with each workspace tool follows its runner features (D54)', () => {
  it.each(CASES)('$features: live $live, outdated $outdated', ({ features, live, outdated }) => {
    const views = viewsOf(features, true);
    expect(views.filter((v) => v.live).map((v) => v.source)).toEqual(live);
    expect(views.filter((v) => v.outdated).map((v) => v.source)).toEqual(outdated);
  });

  it('an offline device is not called outdated', () => {
    expect(viewsOf([], false).map((v) => v.outdated)).toEqual([false, false, false]);
  });
});
