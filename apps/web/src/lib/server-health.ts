import { serverHealthSchema } from '@hive/contracts';
import { api } from './api';
import { serverContract } from './server-contract';

export interface Health {
  version: string | null;
  latencyMs: number;
}

/** GET /api/health: version and round-trip time; also feeds the contract store (PLQ-421) */
export async function fetchServerHealth(): Promise<Health> {
  const t0 = performance.now();
  const raw = await api.get<unknown>('/api/health', { noOrg: true });
  const latencyMs = Math.round(performance.now() - t0);
  const parsed = serverHealthSchema.safeParse(raw);
  if (!parsed.success) return { version: null, latencyMs };
  serverContract.announce(parsed.data);
  return { version: parsed.data.version ?? null, latencyMs };
}

/** shared by the status bar and the contract banner */
export const SERVER_HEALTH_KEY = ['server', 'health'] as const;
