import type { ModuleContext } from '../../sdk.ts';
import { createRemoteDeps, type RemoteAgentsOptions } from './remote/deps.ts';
import { createRemoteAgentRegistry } from './remote/registry.ts';
import { createRemoteSend } from './remote/send.ts';
import { createRemoteTaskControl } from './remote/tasks.ts';

export type { RemoteAgentsOptions } from './remote/deps.ts';
export { classifyError } from './remote/tracker.ts';

export function createRemoteAgents(ctx: ModuleContext, opts: RemoteAgentsOptions) {
  const deps = createRemoteDeps(ctx, opts);
  return {
    ...createRemoteAgentRegistry(deps),
    ...createRemoteSend(deps),
    ...createRemoteTaskControl(deps),
  };
}

export type RemoteAgents = ReturnType<typeof createRemoteAgents>;
