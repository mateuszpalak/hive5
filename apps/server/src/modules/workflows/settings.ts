import { z } from 'zod';
import type { ModuleContext } from '../../sdk.ts';

const pollInterval = ({ defaultMs, minMs }: { defaultMs: number; minMs: number }) =>
  z
    .string()
    .optional()
    .transform((v) => {
      const n = v === undefined ? defaultMs : Number(v);
      return Number.isFinite(n) && n > 0 ? Math.max(n, minMs) : 0;
    });

export const workflowsSettings = z
  .object({
    HIVE_WORKFLOW_GATE_POLL_MS: pollInterval({ defaultMs: 60_000, minMs: 5_000 }),
    HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS: pollInterval({ defaultMs: 600_000, minMs: 60_000 }),
    HIVE_WORKFLOW_DEPLOY_CHECK_MS: pollInterval({ defaultMs: 60_000, minMs: 10_000 }),
  })
  .transform((e) => ({ gatePollMs: e.HIVE_WORKFLOW_GATE_POLL_MS, pullRequestCheckMs: e.HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS, deployCheckMs: e.HIVE_WORKFLOW_DEPLOY_CHECK_MS }));
export type WorkflowsContext = ModuleContext<z.output<typeof workflowsSettings>>;
