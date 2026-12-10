import { z } from 'zod';
import type { ModuleContext } from '../../sdk.ts';

export const workflowsSettings = z
  .object({
    HIVE_WORKFLOW_GATE_POLL_MS: z
      .string()
      .optional()
      .transform((v) => {
        const n = v === undefined ? 60_000 : Number(v);
        return Number.isFinite(n) && n > 0 ? Math.max(n, 5_000) : 0;
      }),
  })
  .transform((e) => ({ gatePollMs: e.HIVE_WORKFLOW_GATE_POLL_MS }));
export type WorkflowsContext = ModuleContext<z.output<typeof workflowsSettings>>;
