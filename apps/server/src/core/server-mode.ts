import type { RunRunnerServerMode } from '@hive/contracts';
import type { HiveConfig } from './config.ts';

export function agentServerMode(config: Pick<HiveConfig, 'modules'>): RunRunnerServerMode | null {
  return config.modules.legacyServerRuntime ? { sandbox: false, networkRestriction: false } : null;
}
