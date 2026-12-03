import type { RunRunnerServerMode } from '@hive/contracts';
import type { HiveConfig } from './config.ts';

/**
 * PLQ-574 (D60, h2): the transitional server mode as `resolveRunRunner`'s `serverMode` input, read
 * in one place from `HIVE_LEGACY_SERVER_RUNTIME=1` (PLQ-571, off by default; PLQ-573 and PLQ-575
 * use the same switch). Off: null, the server never takes a run.
 *
 * On: the server runtime has neither an OS sandbox (`HIVE5_CORE_SANDBOX=none` in the container, or
 * the in-process Agent SDK; docs/HIVE5-CORE.md §9.9) nor the network restriction (D55), so an
 * unattended start still never lands on it (b1): `resolveRunRunner` refuses it.
 */
export function agentServerMode(config: Pick<HiveConfig, 'modules'>): RunRunnerServerMode | null {
  return config.modules.legacyServerRuntime ? { sandbox: false, networkRestriction: false } : null;
}
