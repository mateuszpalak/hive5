import { z } from 'zod';
import { envPositiveMs, type ModuleContext } from '../../sdk.ts';

export const workspaceToolsSettings = z
  .object({
    HIVE_RUNNER_LIVE_LEASE_MS: envPositiveMs,
    HIVE_ORCA_HANDOFF_POLL_MS: envPositiveMs,
  })
  .transform((e) => ({
    liveLeaseMs: e.HIVE_RUNNER_LIVE_LEASE_MS,
    orcaHandoffPollMs: e.HIVE_ORCA_HANDOFF_POLL_MS,
  }));
export type WorkspaceToolsContext = ModuleContext<z.output<typeof workspaceToolsSettings>>;
