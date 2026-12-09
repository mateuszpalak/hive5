import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { registerChatBridge } from './chat-bridge.ts';
import { createRemoteAgents } from './remote.ts';
import * as repo from './repo.ts';
import { guardedFetch } from './net-guard.ts';
import { registerRoutes } from './routes.ts';
import { createSecretBox } from './secrets.ts';
import { mountA2AServer } from './server.ts';
import { createA2AService, type A2AServiceImpl } from './service.ts';

/** D86: optional, an org admin or owner may switch it off (data kept, migrations still run) */
export const manifest = { id: 'a2a', optional: true, requires: [] } satisfies ModuleManifestInput;

/** Test seam: replaces network access of the module (cards and A2A calls of remote agents). */
export interface A2ATestHooks {
  setFetch(fetchImpl: typeof fetch): void;
  /** wait for chat-bridge replies in flight */
  idle(): Promise<void>;
}

/**
 * A2A, the Agent2Agent protocol (v1.0 with v0.3 compatibility, `@a2a-js/sdk`):
 *  - publishes selected Hive5 agents at `/a2a/<orgSlug>/<agentSlug>` (+ `/.well-known/agent-card.json`),
 *    runs executed as the API token owner through `ctx.services.agents`;
 *  - registers external A2A agents ("remote agents"): service `a2a`, `@slug` in chat, agent tools.
 */
export async function register(ctx: ModuleContext): Promise<void> {
  // remote cards / endpoints are chosen by the remote party: public addresses only (SSRF guard)
  const allowedPrivateHosts = ctx.config.modules.a2aAllowedPrivateHosts;
  let fetchImpl: typeof fetch = guardedFetch((input, init) => globalThis.fetch(input, init), { allowedPrivateHosts });
  const remote = createRemoteAgents(ctx, {
    fetch: () => fetchImpl,
    box: createSecretBox(ctx.config.sessionSecret),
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

  registerRoutes(ctx, service);
  const server = await mountA2AServer(ctx);

  ctx.onReady(async () => {
    const n = await repo.markInterruptedTasks(ctx.db);
    if (n.remote || n.served) ctx.log.info(n, 'a2a: marked tasks interrupted by a restart');
  });
  ctx.onClose(() => {
    remote.abortAll('The Hive5 server is stopping');
    server.executor.cancelAll('The Hive5 server is stopping');
  });
}
