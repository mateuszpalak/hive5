import { z } from 'zod';
import { envOffWhenZero, envString, type ModuleContext } from '../../sdk.ts';
import { coreIsolationConfig } from './sandbox-policy.ts';

export type AgentRuntimeMode = 'core' | 'sdk' | 'auto';

export const agentsSettings = z
  .object({
    HIVE_AGENT_RUNTIME: z
      .string()
      .optional()
      .transform((v): AgentRuntimeMode => {
        const t = (v ?? '').trim().toLowerCase();
        return t === 'core' || t === 'sdk' ? t : 'auto';
      }),
    HIVE_LIMIT_PAUSE: envOffWhenZero,
    HIVE_LIMIT_PAUSE_SWEEP: envOffWhenZero,
    HIVE_LIMIT_PAUSE_SWEEP_MS: z
      .string()
      .optional()
      .transform((v) => (Number(v) >= 100 ? Number(v) : null)),
    HIVE5_CORE_SOCKET: envString,
    HIVE5_CORE_STATE_DIR: envString,
    HIVE5_CORE_MCP_URL: envString,
    HIVE5_CORE_SANDBOX: envString,
    HIVE5_CORE_REQUIRE_ISOLATION: envString,
  })
  .transform((e) => ({
    runtime: e.HIVE_AGENT_RUNTIME,
    limitPause: e.HIVE_LIMIT_PAUSE,
    limitPauseSweep: e.HIVE_LIMIT_PAUSE_SWEEP,
    limitPauseSweepMs: e.HIVE_LIMIT_PAUSE_SWEEP_MS,
    coreSocket: { HIVE5_CORE_SOCKET: e.HIVE5_CORE_SOCKET, HIVE5_CORE_STATE_DIR: e.HIVE5_CORE_STATE_DIR },
    coreMcpUrl: e.HIVE5_CORE_MCP_URL ?? '',
    coreIsolation: coreIsolationConfig({ HIVE5_CORE_SANDBOX: e.HIVE5_CORE_SANDBOX, HIVE5_CORE_REQUIRE_ISOLATION: e.HIVE5_CORE_REQUIRE_ISOLATION }),
  }));
export type AgentsSettings = z.output<typeof agentsSettings>;
export type AgentsContext = ModuleContext<AgentsSettings>;
