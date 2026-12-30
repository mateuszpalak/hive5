import type { ModuleManifestInput } from '../../sdk.ts';
import { createLinearBridge } from './bridge.ts';
import { registerLinearRoutes } from './routes.ts';
import { linearSettings, type LinearContext } from './settings.ts';
import { MODULE_ID } from './types.ts';

export const manifest = { id: MODULE_ID, optional: true, requires: ['tasks'], settings: linearSettings } satisfies ModuleManifestInput;

export async function register(ctx: LinearContext): Promise<void> {
  const linear = createLinearBridge(ctx);
  registerLinearRoutes(ctx, linear);

  ctx.bus.on('integration.event', async (ev) => {
    await linear.handleIntegrationEvent(ev);
  });
  ctx.bus.on('task.updated', async (ev) => {
    await linear.pushStatus(ev);
  });

  ctx.bus.on('project.updated', ({ project }) => {
    void linear.projectChanged(project.orgId).catch((err: unknown) => ctx.log.warn({ err, orgId: project.orgId }, 'tasks/linear: could not apply the chosen projects'));
  });

  ctx.onReady(() => {
    if (ctx.settings.linearScheduler) linear.start();
  });
  ctx.onClose(() => {
    linear.stop();
  });
}
