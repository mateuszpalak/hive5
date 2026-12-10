import { serverHealthSchema, type SupportContact } from '@hive/contracts';
import { api, ContractError } from './api';
import { serverContract } from './server-contract';

export interface Health {
  version: string | null;
  latencyMs: number;
  support: SupportContact | null;
}

export async function fetchServerHealth(): Promise<Health> {
  const t0 = performance.now();
  try {
    const health = await api.get('/api/health', serverHealthSchema, { noOrg: true });
    serverContract.noteVersion(health.version ?? null);
    serverContract.announce(health);
    const support = health.support?.url || health.support?.email ? health.support : null;
    return { version: health.version ?? null, latencyMs: Math.round(performance.now() - t0), support };
  } catch (err) {
    if (err instanceof ContractError) return { version: null, latencyMs: Math.round(performance.now() - t0), support: null };
    throw err;
  }
}

export const SERVER_HEALTH_KEY = ['server', 'health'] as const;
