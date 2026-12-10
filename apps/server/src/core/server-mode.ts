import type { RunRunnerServerMode } from '@hive/contracts';
import type { HiveConfig } from './config.ts';

export function agentServerMode(config: Pick<HiveConfig, 'legacyServerRuntime'>): RunRunnerServerMode | null {
  return config.legacyServerRuntime ? { sandbox: false, networkRestriction: false } : null;
}
