import { LIVE_ENVIRONMENT_STATES, isRunTerminal, type EnvironmentReason, type EnvironmentState, type Id, type RunEnvironment, type RunnerJob, type RunnerJobEnvironment } from '@hive/contracts';
import type { StoredReport } from './environments-repo.ts';
import type { DeviceRecord } from './repo.ts';
import type { RunnersRuntime } from './runtime.ts';

function serverReport(state: EnvironmentState, reason: EnvironmentReason | null): StoredReport {
  return { state, step: null, reason, url: null, missing: [], exitCode: null, output: null };
}

function worksOnATaskRepository(job: RunnerJob): job is RunnerJob & { repo: NonNullable<RunnerJob['repo']> } {
  return Boolean(job.repo && job.taskId && job.workspace === 'task_worktree' && !job.privateConversation);
}

export async function jobEnvironment(rt: RunnersRuntime, device: DeviceRecord, job: RunnerJob): Promise<RunnerJobEnvironment | null> {
  if (!worksOnATaskRepository(job)) return null;
  const { id: repoId, projectId } = job.repo;
  const settings = await rt.environments.forUser(job.orgId, repoId, device.ownerId);
  if (!settings) return null;
  const run = { runId: job.runId, orgId: job.orgId, deviceId: device.id, repoId, projectId, fingerprint: settings.fingerprint };
  const refusal: EnvironmentReason | null = !settings.allowedOnMyDevices ? 'needs_consent' : !rt.hub.supportsFeature(device.id, 'environments') ? 'device_outdated' : null;
  if (refusal) {
    await rt.environments.begin(run, serverReport('unavailable', refusal));
    return null;
  }
  await rt.environments.begin(run, serverReport('starting', null));
  const { setup, start, port, healthPath, variables, browser } = settings;
  return { repoId, setup, start, port, healthPath, variables, browser };
}

export async function runEnvironment({ ctx, environments }: Pick<RunnersRuntime, 'ctx' | 'environments'>, runId: Id): Promise<RunEnvironment | null> {
  const environment = await environments.ofRun(runId);
  if (!environment || !LIVE_ENVIRONMENT_STATES.includes(environment.state)) return environment;
  const run = await ctx.services.agents.getRun(runId);
  return run && !isRunTerminal(run.status) ? environment : { ...environment, state: 'stopped', step: null, url: null };
}
