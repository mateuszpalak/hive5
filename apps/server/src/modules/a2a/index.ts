import type { ModuleManifestInput } from '../../sdk.ts';
import { registerChatBridge } from './chat-bridge.ts';
import { createRemoteAgents } from './remote.ts';
import * as repo from './repo.ts';
import { guardedFetch } from './net-guard.ts';
import { registerRoutes } from './routes.ts';
import { a2aSecretBox } from './secrets.ts';
import { mountA2AServer } from './server.ts';
import { createA2AService, type A2AServiceImpl } from './service.ts';
import { registerTokenRoutes } from './token-routes.ts';
import { createA2ATokens } from './tokens.ts';
import { a2aSettings, type A2AContext } from './settings.ts';

export const manifest = { id: 'a2a', optional: true, requires: [], settings: a2aSettings } satisfies ModuleManifestInput;

export interface A2ATestHooks {
  setFetch(fetchImpl: typeof fetch): void;
  idle(): Promise<void>;
}

export async function register(ctx: A2AContext): Promise<void> {
  const allowedPrivateHosts = ctx.settings.allowedPrivateHosts;
  let fetchImpl: typeof fetch = guardedFetch((input, init) => globalThis.fetch(input, init), { allowedPrivateHosts });
  const remote = createRemoteAgents(ctx, {
    fetch: () => fetchImpl,
    box: a2aSecretBox(ctx.config.sessionSecret),
    ...(ctx.config.env === 'test' ? { pollMinMs: 20, pollMaxMs: 100 } : {}),
  });
  const service = createA2AService(ctx, remote);
  const bridge = registerChatBridge(ctx, remote);
  const hooks: A2ATestHooks = {
    setFetch(f) {
      fetchImpl = f;
    },
    idle: () => bridge.idle(),
  };
  ctx.services.provide('a2a', Object.assign(service, { testHooks: hooks }) as A2AServiceImpl & { testHooks: A2ATestHooks });

  const tokens = createA2ATokens(ctx.db, ctx.config.sessionSecret);
  ctx.bus.on('org.member.removed', ({ orgId, userId }) => tokens.revokeForMember(orgId, userId));
  registerRoutes(ctx, service);
  registerTokenRoutes(ctx, tokens);
  const server = await mountA2AServer(ctx, tokens);

  ctx.onReady(async () => {
    const n = await repo.markInterruptedTasks(ctx.db);
    if (n.remote || n.served) ctx.log.info(n, 'a2a: marked tasks interrupted by a restart');
  });
  ctx.onClose(() => {
    remote.abortAll('The Hive5 server is stopping');
    server.executor.cancelAll('The Hive5 server is stopping');
  });
}
