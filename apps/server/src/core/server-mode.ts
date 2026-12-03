import type { RunRunnerServerMode } from '@hive/contracts';
import type { HiveConfig } from './config.ts';

/**
 * PLQ-574 (D60, h2): the transitional server mode as `resolveRunRunner`'s `serverMode` input, read
 * in one place. PLQ-573 / PLQ-575 add the real switch (`HIVE_AGENT_RUNTIME` value plus an admin
 * switch, off by default); until then this helper is the single point to repoint at it.
 *
 * Today the server runtime is always present (there is no off switch on `main` yet), so the mode
 * counts as on. It has neither an OS sandbox (`HIVE5_CORE_SANDBOX=none` in the container, or the
 * in-process Agent SDK; docs/HIVE5-CORE.md §9.9) nor the network restriction (D55), so an
 * unattended start never lands on it (b1): `resolveRunRunner` refuses it. Attended runs may.
 */
export function agentServerMode(config: Pick<HiveConfig, 'modules'>): RunRunnerServerMode | null {
  void config.modules.agentRuntime;
  return { sandbox: false, networkRestriction: false };
}
