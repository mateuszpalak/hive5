import { z } from 'zod';
import { envPositiveMs, envString, type ModuleContext } from '../../sdk.ts';

export const runnersSettings = z
  .object({
    HIVE_RUNNER_RESUME_GRACE_MS: envPositiveMs,
    HIVE_HOST_RUNNER_SECRET_HASH: envString,
    HIVE_PREVIEW_URL: envString,
    HIVE_RUNNER_RELEASE_URL: envString,
  })
  .transform((e) => ({
    resumeGraceMs: e.HIVE_RUNNER_RESUME_GRACE_MS,
    hostRunnerSecretHash: e.HIVE_HOST_RUNNER_SECRET_HASH,
    previewUrl: e.HIVE_PREVIEW_URL,
    releaseUrl: e.HIVE_RUNNER_RELEASE_URL,
  }));
export type RunnersContext = ModuleContext<z.output<typeof runnersSettings>>;
