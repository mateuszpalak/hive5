import type { Id } from '../primitives.ts';
import type { ProviderDeviceLogin } from '../providers.ts';
import type { RepoEnvironmentTrial, RunEnvironment } from '../environments.ts';
import type { BrowserCheckOutcome, BrowserCheckRequest } from '../browser-check.ts';
import type { CommandCheckDevice, CommandCheckOutcome, VersionFiles } from '../command-check.ts';
import type { Runner } from '../runner-jobs.ts';
import type { RunnerFeature, RunnerJudgeInput, RunnerJudgeOutcome, RunnerOrphan, RunnerOrphanAdoption } from '../runner-protocol.ts';
import type { RunRunnerDevice } from '../run-runner.ts';
import type { DeviceReviewOp, DeviceReviewResult } from '../device-review.ts';

export interface RunnersService {
  resolveDevice(userId: Id, orgId: Id, target: string): Promise<{ deviceId: Id; online: boolean } | null>;
  deviceRunner(deviceId: Id): Runner | null;
  preferredDeviceOf(userId: Id, orgId: Id): Promise<Id | null>;
  supportsFeature(deviceId: Id, feature: RunnerFeature): boolean;
  judge(input: RunnerJudgeInput): Promise<RunnerJudgeOutcome>;
  providerLogins(userId: Id, provider: string): Promise<ProviderDeviceLogin[]>;
  devicesOf(userId: Id, orgId: Id): Promise<{ id: Id; name: string; online: boolean; myDevice: boolean }[]>;
  runRunnerDevices(userId: Id, orgId: Id): Promise<RunRunnerDevice[]>;
  visibleDevices(userId: Id, orgId: Id): Promise<{ id: Id; name: string; online: boolean; ownerId: Id }[]>;
  reviewGit<T extends DeviceReviewOp>(deviceId: Id, request: T & { cwd: string }, timeoutMs?: number): Promise<DeviceReviewResult<T['op']>>;
  releaseRun(deviceId: Id, runId: Id): boolean;
  freeSlots(deviceId: Id): number | null;
  runEnvironment(runId: Id): Promise<RunEnvironment | null>;
  offersBrowser(runId: Id): Promise<boolean>;
  checkInBrowser(runId: Id, request: BrowserCheckRequest): Promise<BrowserCheckOutcome>;
  commandCheckDevice(runId: Id): Promise<CommandCheckDevice | null>;
  runCommandChecks(runId: Id, names: string[], files: VersionFiles): Promise<CommandCheckOutcome>;
  environmentTrial(orgId: Id, repoId: Id): Promise<RepoEnvironmentTrial>;
}

export interface RunOrphansPort {
  adopt(orphan: RunnerOrphan): Promise<RunnerOrphanAdoption | null>;
}
