import { z } from 'zod';
import { envPositiveMs, envString, type ModuleContext } from '../../sdk.ts';

export const runnersSettings = z
  .object({
    HIVE_RUNNER_RESUME_GRACE_MS: envPositiveMs,
    HIVE_RUNNER_LIVE_LEASE_MS: envPositiveMs,
    HIVE_ORCA_HANDOFF_POLL_MS: envPositiveMs,
    HIVE_HOST_RUNNER_SECRET_HASH: envString,
  })
  .transform((e) => ({
    resumeGraceMs: e.HIVE_RUNNER_RESUME_GRACE_MS,
    liveLeaseMs: e.HIVE_RUNNER_LIVE_LEASE_MS,
    orcaHandoffPollMs: e.HIVE_ORCA_HANDOFF_POLL_MS,
    hostRunnerSecretHash: e.HIVE_HOST_RUNNER_SECRET_HASH,
  }));
export type RunnersContext = ModuleContext<z.output<typeof runnersSettings>>;
