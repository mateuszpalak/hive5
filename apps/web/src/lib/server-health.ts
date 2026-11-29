import { serverHealthSchema } from '@hive/contracts';
import { api, ContractError } from './api';
import { serverContract } from './server-contract';

export interface Health {
  version: string | null;
  latencyMs: number;
}

/** GET /api/health: version and round-trip time; also feeds the contract store (PLQ-421) */
export async function fetchServerHealth(): Promise<Health> {
  const t0 = performance.now();
  try {
    const health = await api.get('/api/health', serverHealthSchema, { noOrg: true });
    serverContract.noteVersion(health.version ?? null);
    serverContract.announce(health);
    return { version: health.version ?? null, latencyMs: Math.round(performance.now() - t0) };
  } catch (err) {
    // a health body we cannot read says nothing about the contract: keep the round-trip time only
    if (err instanceof ContractError) return { version: null, latencyMs: Math.round(performance.now() - t0) };
    throw err;
  }
}

/** shared by the status bar and the contract banner */
export const SERVER_HEALTH_KEY = ['server', 'health'] as const;
