import type { DeviceWorkspaceService } from '@hive/contracts';
import type { ModuleManifestInput } from '../../sdk.ts';
import { registerOrcaHandoffs } from './orca-handoff.ts';
import { registerLocalSessionRoutes } from './routes.ts';
import { createWorkspaceRuntime, listenForSettings, MODULE_ID, watchDevices } from './runtime.ts';
import { workspaceToolsSettings, type WorkspaceToolsContext } from './settings.ts';

export const manifest = { id: MODULE_ID, optional: true, requires: [], settings: workspaceToolsSettings } satisfies ModuleManifestInput;

export async function register(ctx: WorkspaceToolsContext): Promise<void> {
  const rt = createWorkspaceRuntime(ctx, lazyDevices(ctx));
  ctx.services.provide('workspaceGate', { assertOn: (source, orgId, userId) => rt.assertWorkspaceOn(source, orgId, userId) });
  listenForSettings(rt);
  let unwatch: (() => void) | undefined;
  ctx.onReady(() => {
    unwatch = watchDevices(rt);
  });
  registerLocalSessionRoutes(rt);
  registerOrcaHandoffs(rt);
  ctx.onClose(() => {
    unwatch?.();
    rt.live.dispose();
  });
}

function lazyDevices(ctx: WorkspaceToolsContext): DeviceWorkspaceService {
  return new Proxy({} as DeviceWorkspaceService, {
    get(_target, key) {
      const service = ctx.services.deviceWorkspace;
      const value: unknown = Reflect.get(service, key);
      return typeof value === 'function' ? value.bind(service) : value;
    },
  });
}
