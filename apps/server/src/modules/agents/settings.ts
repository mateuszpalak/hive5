import { z } from 'zod';
import { envOffWhenZero, type ModuleContext } from '../../sdk.ts';

export const agentsSettings = z
  .object({
    HIVE_LIMIT_PAUSE: envOffWhenZero,
    HIVE_LIMIT_PAUSE_SWEEP: envOffWhenZero,
    HIVE_LIMIT_PAUSE_SWEEP_MS: z
      .string()
      .optional()
      .transform((v) => (Number(v) >= 100 ? Number(v) : null)),
  })
  .transform((e) => ({
    limitPause: e.HIVE_LIMIT_PAUSE,
    limitPauseSweep: e.HIVE_LIMIT_PAUSE_SWEEP,
    limitPauseSweepMs: e.HIVE_LIMIT_PAUSE_SWEEP_MS,
  }));
export type AgentsSettings = z.output<typeof agentsSettings>;
export type AgentsContext = ModuleContext<AgentsSettings>;
