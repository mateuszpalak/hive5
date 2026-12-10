import { serverContractInfo, type ServerHealth } from '@hive/contracts';
import type { FastifyInstance } from 'fastify';
import type { CoreRoutesDeps } from './deps.ts';

export function registerHealthRoute(app: FastifyInstance, deps: CoreRoutesDeps): void {
  const { db, hub } = deps;

  app.get('/api/health', async () => {
    await db`SELECT 1`;
    const support = deps.support?.url || deps.support?.email ? { support: deps.support } : {};
    const health: ServerHealth = { ok: true, version: deps.version, connections: hub.connectionCount, ...serverContractInfo(), ...support };
    return health;
  });
}
